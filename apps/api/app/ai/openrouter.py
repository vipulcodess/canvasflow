"""Async OpenRouter HTTP client with completion, SSE streaming, and cost tracking."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator, Mapping, Sequence
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field

from app.ai.tracking import PricingCatalog, TokenUsage, parse_usage

MessageRole = Literal["system", "user", "assistant", "tool"]

_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({429, 502, 503, 504})


class OpenRouterError(Exception):
    """Base exception raised for OpenRouter configuration or upstream API errors."""

    def __init__(
        self,
        detail: str,
        *,
        status_code: int = 502,
        code: str = "OPENROUTER_ERROR",
        retryable: bool = False,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        self.code = code
        self.retryable = retryable


class OpenRouterConfigError(OpenRouterError):
    """Raised when OpenRouter credentials or required settings are missing."""

    def __init__(self, detail: str = "OpenRouter API key is not configured") -> None:
        super().__init__(
            detail,
            status_code=503,
            code="OPENROUTER_NOT_CONFIGURED",
            retryable=False,
        )


class OpenRouterRateLimitError(OpenRouterError):
    """Raised when OpenRouter responds with HTTP 429 Too Many Requests."""

    def __init__(self, detail: str = "OpenRouter rate limit exceeded") -> None:
        super().__init__(
            detail,
            status_code=429,
            code="OPENROUTER_RATE_LIMIT",
            retryable=True,
        )


class OpenRouterUpstreamError(OpenRouterError):
    """Raised on upstream HTTP 4xx/5xx, transport failures, or malformed payloads."""

    def __init__(
        self,
        detail: str,
        *,
        status_code: int = 502,
        code: str = "OPENROUTER_UPSTREAM_ERROR",
        retryable: bool = False,
    ) -> None:
        super().__init__(
            detail,
            status_code=status_code,
            code=code,
            retryable=retryable,
        )


class ChatMessage(BaseModel):
    """Single chat message sent to OpenRouter `/chat/completions`."""

    role: MessageRole
    content: str


class ChatCompletionResult(BaseModel):
    """Normalized non-streaming OpenRouter completion response with usage & latency."""

    id: str | None = None
    model: str = Field(min_length=1)
    content: str
    finish_reason: str | None = None
    usage: TokenUsage = Field(default_factory=TokenUsage)
    latency_ms: float = Field(ge=0.0)


class StreamChunk(BaseModel):
    """Single parsed delta or trailing usage chunk from OpenRouter SSE stream."""

    delta: str = ""
    finish_reason: str | None = None
    model: str | None = None
    usage: TokenUsage | None = None


def _extract_message_text(raw_content: object) -> str:
    if isinstance(raw_content, str):
        return raw_content
    if isinstance(raw_content, list):
        parts: list[str] = []
        for item in raw_content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, Mapping):
                text_val = item.get("text")
                if isinstance(text_val, str):
                    parts.append(text_val)
        return "".join(parts)
    return ""


def _parse_error_payload(raw_body: bytes, fallback_status: int) -> tuple[str, str]:
    text = raw_body.decode("utf-8", errors="replace").strip()
    if not text:
        return f"OpenRouter returned HTTP {fallback_status}", "OPENROUTER_UPSTREAM_ERROR"
    try:
        parsed = json.loads(text)
    except ValueError:
        return text[:300], "OPENROUTER_UPSTREAM_ERROR"

    if isinstance(parsed, Mapping):
        err = parsed.get("error")
        if isinstance(err, Mapping):
            message = err.get("message")
            code = err.get("code")
            resolved_msg = (
                message.strip()
                if isinstance(message, str) and message.strip()
                else f"OpenRouter returned HTTP {fallback_status}"
            )
            resolved_code = (
                str(code).strip() if code is not None and str(code).strip() else "OPENROUTER_ERROR"
            )
            return resolved_msg, resolved_code
        detail = parsed.get("detail")
        if isinstance(detail, str) and detail.strip():
            return detail.strip(), "OPENROUTER_UPSTREAM_ERROR"

    return text[:300], "OPENROUTER_UPSTREAM_ERROR"


def _build_error_from_status(status_code: int, body: bytes) -> OpenRouterError:
    message, code = _parse_error_payload(body, status_code)
    if status_code == 429:
        return OpenRouterRateLimitError(message)
    return OpenRouterUpstreamError(
        message,
        status_code=status_code,
        code=code,
        retryable=status_code in _RETRYABLE_STATUS_CODES,
    )


class OpenRouterClient:
    """Async client for OpenRouter chat completions and SSE streaming."""

    def __init__(
        self,
        *,
        api_key: str | None,
        base_url: str = "https://openrouter.ai/api/v1",
        app_url: str = "http://localhost:3000",
        app_title: str = "CanvasFlow",
        timeout_seconds: float = 60.0,
        max_retries: int = 1,
        retry_backoff_seconds: float = 0.25,
        pricing: PricingCatalog | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._api_key = api_key.strip() if api_key and api_key.strip() else None
        self._base_url = base_url.rstrip("/")
        self._app_url = app_url
        self._app_title = app_title
        self._timeout_seconds = max(1.0, timeout_seconds)
        self._max_retries = max(0, max_retries)
        self._retry_backoff_seconds = max(0.0, retry_backoff_seconds)
        self._pricing = pricing or PricingCatalog()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            base_url=self._base_url,
            timeout=self._timeout_seconds,
        )

    @property
    def is_configured(self) -> bool:
        """Return True when an OpenRouter API key is configured."""
        return self._api_key is not None

    @property
    def pricing(self) -> PricingCatalog:
        """Return the pricing catalog used by this client."""
        return self._pricing

    async def __aenter__(self) -> OpenRouterClient:
        return self

    async def __aexit__(self, *args: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        """Close the underlying AsyncClient if owned by this instance."""
        if self._owns_client:
            await self._client.aclose()

    def _require_headers(self) -> dict[str, str]:
        if not self._api_key:
            raise OpenRouterConfigError()
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        if self._app_url:
            headers["HTTP-Referer"] = self._app_url
        if self._app_title:
            headers["X-Title"] = self._app_title
        return headers

    def _endpoint(self, path: str) -> str:
        # When an injected client omits base_url, pass the full URL so calls still work.
        if self._owns_client or str(self._client.base_url):
            return path
        return f"{self._base_url}{path}"

    @staticmethod
    def _build_payload(
        *,
        model: str,
        messages: Sequence[ChatMessage],
        stream: bool,
        temperature: float | None = None,
        max_tokens: int | None = None,
        response_format: Mapping[str, Any] | None = None,
        extra_body: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": model,
            "messages": [{"role": msg.role, "content": msg.content} for msg in messages],
            "stream": stream,
            "usage": {"include": True},
        }
        if temperature is not None:
            payload["temperature"] = temperature
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if response_format is not None:
            payload["response_format"] = dict(response_format)
        if extra_body:
            for key, value in extra_body.items():
                if key not in payload:
                    payload[key] = value
        return payload

    async def complete(
        self,
        *,
        model: str,
        messages: Sequence[ChatMessage],
        temperature: float | None = None,
        max_tokens: int | None = None,
        response_format: Mapping[str, Any] | None = None,
        extra_body: Mapping[str, Any] | None = None,
    ) -> ChatCompletionResult:
        """Execute a non-streaming chat completion request and return parsed usage/cost."""
        headers = self._require_headers()
        payload = self._build_payload(
            model=model,
            messages=messages,
            stream=False,
            temperature=temperature,
            max_tokens=max_tokens,
            response_format=response_format,
            extra_body=extra_body,
        )
        endpoint = self._endpoint("/chat/completions")

        last_error: OpenRouterError | None = None
        for attempt in range(self._max_retries + 1):
            started = time.perf_counter()
            try:
                response = await self._client.post(endpoint, json=payload, headers=headers)
            except httpx.TimeoutException as exc:
                last_error = OpenRouterUpstreamError(
                    "OpenRouter request timed out",
                    status_code=504,
                    code="OPENROUTER_TIMEOUT",
                    retryable=True,
                )
                if attempt < self._max_retries:
                    await self._sleep_backoff(attempt)
                    continue
                raise last_error from exc
            except httpx.TransportError as exc:
                last_error = OpenRouterUpstreamError(
                    f"OpenRouter transport error: {exc}",
                    status_code=502,
                    code="OPENROUTER_TRANSPORT_ERROR",
                    retryable=True,
                )
                if attempt < self._max_retries:
                    await self._sleep_backoff(attempt)
                    continue
                raise last_error from exc

            latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
            if response.status_code >= 400:
                err = _build_error_from_status(response.status_code, response.content)
                if err.retryable and attempt < self._max_retries:
                    last_error = err
                    await self._sleep_backoff(attempt)
                    continue
                raise err

            return self._parse_completion_response(
                response=response,
                requested_model=model,
                latency_ms=latency_ms,
            )

        assert last_error is not None
        raise last_error

    async def stream_complete(
        self,
        *,
        model: str,
        messages: Sequence[ChatMessage],
        temperature: float | None = None,
        max_tokens: int | None = None,
        response_format: Mapping[str, Any] | None = None,
        extra_body: Mapping[str, Any] | None = None,
    ) -> AsyncIterator[StreamChunk]:
        """Stream OpenRouter SSE completion chunks and trailing usage metrics."""
        headers = self._require_headers()
        payload = self._build_payload(
            model=model,
            messages=messages,
            stream=True,
            temperature=temperature,
            max_tokens=max_tokens,
            response_format=response_format,
            extra_body=extra_body,
        )
        endpoint = self._endpoint("/chat/completions")

        try:
            async with self._client.stream(
                "POST",
                endpoint,
                json=payload,
                headers=headers,
            ) as response:
                if response.status_code >= 400:
                    body = await response.aread()
                    raise _build_error_from_status(response.status_code, body)

                active_model = model
                async for raw_line in response.aiter_lines():
                    line = raw_line.strip()
                    if not line or line.startswith(":"):
                        continue
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if not data_str:
                        continue
                    if data_str == "[DONE]":
                        break

                    chunk_data = self._decode_sse_json(data_str)
                    if "error" in chunk_data and isinstance(chunk_data["error"], Mapping):
                        err_map = chunk_data["error"]
                        msg = str(err_map.get("message") or "OpenRouter stream error")
                        code = str(err_map.get("code") or "OPENROUTER_STREAM_ERROR")
                        raise OpenRouterUpstreamError(msg, status_code=502, code=code)

                    chunk_model = chunk_data.get("model")
                    if isinstance(chunk_model, str) and chunk_model.strip():
                        active_model = chunk_model.strip()

                    delta_text = ""
                    finish_reason: str | None = None
                    choices = chunk_data.get("choices")
                    if isinstance(choices, list) and choices:
                        first_choice = choices[0]
                        if isinstance(first_choice, Mapping):
                            raw_finish = first_choice.get("finish_reason")
                            if isinstance(raw_finish, str) and raw_finish:
                                finish_reason = raw_finish
                            delta = first_choice.get("delta")
                            if isinstance(delta, Mapping):
                                delta_text = _extract_message_text(delta.get("content"))

                    usage: TokenUsage | None = None
                    raw_usage = chunk_data.get("usage")
                    if isinstance(raw_usage, Mapping):
                        usage = parse_usage(
                            raw_usage,
                            model=active_model,
                            pricing=self._pricing,
                        )

                    if delta_text or finish_reason is not None or usage is not None:
                        yield StreamChunk(
                            delta=delta_text,
                            finish_reason=finish_reason,
                            model=active_model,
                            usage=usage,
                        )
        except httpx.TimeoutException as exc:
            raise OpenRouterUpstreamError(
                "OpenRouter stream timed out",
                status_code=504,
                code="OPENROUTER_TIMEOUT",
                retryable=True,
            ) from exc
        except httpx.TransportError as exc:
            raise OpenRouterUpstreamError(
                f"OpenRouter stream transport error: {exc}",
                status_code=502,
                code="OPENROUTER_TRANSPORT_ERROR",
                retryable=True,
            ) from exc

    async def _sleep_backoff(self, attempt: int) -> None:
        if self._retry_backoff_seconds > 0:
            await asyncio.sleep(self._retry_backoff_seconds * (2**attempt))

    @staticmethod
    def _decode_sse_json(data_str: str) -> Mapping[str, Any]:
        try:
            parsed = json.loads(data_str)
        except ValueError as exc:
            raise OpenRouterUpstreamError(
                "Invalid JSON in OpenRouter SSE chunk",
                status_code=502,
                code="OPENROUTER_INVALID_STREAM",
            ) from exc
        if not isinstance(parsed, Mapping):
            raise OpenRouterUpstreamError(
                "Unexpected non-object OpenRouter SSE chunk",
                status_code=502,
                code="OPENROUTER_INVALID_STREAM",
            )
        return parsed

    def _parse_completion_response(
        self,
        *,
        response: httpx.Response,
        requested_model: str,
        latency_ms: float,
    ) -> ChatCompletionResult:
        try:
            data = response.json()
        except ValueError as exc:
            raise OpenRouterUpstreamError(
                "Invalid JSON in OpenRouter response",
                status_code=502,
                code="OPENROUTER_INVALID_JSON",
            ) from exc

        if not isinstance(data, Mapping):
            raise OpenRouterUpstreamError(
                "Unexpected OpenRouter response format",
                status_code=502,
                code="OPENROUTER_INVALID_JSON",
            )

        if "error" in data and isinstance(data["error"], Mapping):
            err_map = data["error"]
            msg = str(err_map.get("message") or "OpenRouter API error")
            code = str(err_map.get("code") or "OPENROUTER_ERROR")
            raise OpenRouterUpstreamError(msg, status_code=502, code=code)

        choices = data.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], Mapping):
            raise OpenRouterUpstreamError(
                "OpenRouter response missing choices",
                status_code=502,
                code="OPENROUTER_INVALID_RESPONSE",
            )

        first = choices[0]
        message = first.get("message")
        if not isinstance(message, Mapping):
            raise OpenRouterUpstreamError(
                "OpenRouter choice missing message payload",
                status_code=502,
                code="OPENROUTER_INVALID_RESPONSE",
            )

        content = _extract_message_text(message.get("content"))
        raw_model = data.get("model")
        resolved_model = (
            raw_model.strip()
            if isinstance(raw_model, str) and raw_model.strip()
            else requested_model
        )
        raw_finish = first.get("finish_reason")
        finish_reason = raw_finish if isinstance(raw_finish, str) and raw_finish else None
        raw_id = data.get("id")
        completion_id = raw_id if isinstance(raw_id, str) and raw_id else None

        raw_usage = data.get("usage")
        usage = parse_usage(
            raw_usage if isinstance(raw_usage, Mapping) else None,
            model=resolved_model,
            pricing=self._pricing,
        )

        return ChatCompletionResult(
            id=completion_id,
            model=resolved_model,
            content=content,
            finish_reason=finish_reason,
            usage=usage,
            latency_ms=latency_ms,
        )
