"use client";

import type { ChartComponent, ChartDatumValue } from "@canvasflow/schemas";
import { useMemo, useState } from "react";
import { ComponentFrame } from "./ComponentFrame";

const DEFAULT_PALETTE = [
  "#6366f1",
  "#10b981",
  "#f59e0b",
  "#38bdf8",
  "#ec4899",
  "#a855f7",
] as const;

const SVG_WIDTH = 640;
const SVG_HEIGHT = 280;
const PAD = { top: 20, right: 20, bottom: 42, left: 56 };
const PLOT_W = SVG_WIDTH - PAD.left - PAD.right;
const PLOT_H = SVG_HEIGHT - PAD.top - PAD.bottom;

function toNumeric(value: ChartDatumValue | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function formatTick(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(value) >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function describePieSlice(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): string {
  const fullCircle = endAngle - startAngle >= Math.PI * 2 - 1e-4;
  if (fullCircle) {
    return [
      `M ${cx} ${cy - r}`,
      `A ${r} ${r} 0 1 1 ${cx} ${cy + r}`,
      `A ${r} ${r} 0 1 1 ${cx} ${cy - r}`,
      "Z",
    ].join(" ");
  }
  const x1 = cx + r * Math.cos(startAngle);
  const y1 = cy + r * Math.sin(startAngle);
  const x2 = cx + r * Math.cos(endAngle);
  const y2 = cy + r * Math.sin(endAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
  return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
}

export interface ChartRendererProps {
  component: ChartComponent;
  isLive?: boolean;
}

export function ChartRenderer({ component, isLive = false }: ChartRendererProps) {
  const {
    chartType,
    xKey,
    series,
    data,
    xLabel,
    yLabel,
    showLegend = true,
    stacked = false,
  } = component.props;

  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const resolvedSeries = useMemo(
    () =>
      series.map((item, idx) => ({
        ...item,
        resolvedColor: item.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length],
      })),
    [series],
  );

  const { yMin, yMax } = useMemo(() => {
    if (data.length === 0) {
      return { yMin: 0, yMax: 100 };
    }

    let minVal = 0;
    let maxVal = 0;

    if (stacked && (chartType === "bar" || chartType === "area")) {
      for (const row of data) {
        let sum = 0;
        for (const s of resolvedSeries) {
          sum += Math.max(0, toNumeric(row[s.key]));
        }
        maxVal = Math.max(maxVal, sum);
      }
    } else {
      const vals: number[] = [];
      for (const row of data) {
        for (const s of resolvedSeries) {
          vals.push(toNumeric(row[s.key]));
        }
      }
      if (vals.length > 0) {
        minVal = Math.min(0, ...vals);
        maxVal = Math.max(0, ...vals);
      }
    }

    if (maxVal === minVal) {
      maxVal = minVal === 0 ? 10 : minVal + Math.abs(minVal) * 0.2;
    }

    return { yMin: minVal, yMax: maxVal };
  }, [chartType, data, resolvedSeries, stacked]);

  const activeDatum = hoveredIndex !== null ? data[hoveredIndex] : undefined;

  if (data.length === 0) {
    return (
      <ComponentFrame component={component} isLive={isLive}>
        <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-950/50 text-xs text-zinc-500">
          No chart data available.
        </div>
      </ComponentFrame>
    );
  }

  const ySpan = yMax - yMin || 1;
  const yToPx = (val: number) => PAD.top + PLOT_H - ((val - yMin) / ySpan) * PLOT_H;
  const zeroY = yToPx(0);
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => yMin + t * ySpan);
  const xStep = PLOT_W / Math.max(data.length, 1);
  const xCenter = (idx: number) =>
    data.length === 1
      ? PAD.left + PLOT_W / 2
      : PAD.left + (idx / (data.length - 1)) * PLOT_W;

  const pieSlices = (() => {
    if (chartType !== "pie") return [];
    const primaryKey = resolvedSeries[0]?.key;
    if (!primaryKey) return [];
    const values = data.map((row) => Math.max(0, toNumeric(row[primaryKey])));
    const total = values.reduce((acc, v) => acc + v, 0);
    if (total <= 0) return [];

    let angle = -Math.PI / 2;
    return data.map((row, idx) => {
      const value = values[idx];
      const sweep = (value / total) * Math.PI * 2;
      const start = angle;
      const end = angle + sweep;
      angle = end;
      return {
        idx,
        label: String(row[xKey] ?? `Item ${idx + 1}`),
        value,
        pct: Math.round((value / total) * 100),
        color: DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length],
        path: describePieSlice(140, 125, 92, start, end),
      };
    });
  })();

  return (
    <ComponentFrame component={component} isLive={isLive}>
      <div className="space-y-3">
        {chartType === "pie" ? (
          <div className="grid items-center gap-4 sm:grid-cols-[280px_1fr]">
            <svg
              role="img"
              aria-label={component.title}
              viewBox="0 0 280 250"
              className="mx-auto h-56 w-full max-w-[280px]"
            >
              {pieSlices.map((slice) => (
                <path
                  key={slice.idx}
                  d={slice.path}
                  fill={slice.color}
                  stroke="#09090b"
                  strokeWidth={2}
                  opacity={hoveredIndex === null || hoveredIndex === slice.idx ? 1 : 0.45}
                  onMouseEnter={() => setHoveredIndex(slice.idx)}
                  onMouseLeave={() => setHoveredIndex(null)}
                >
                  <title>{`${slice.label}: ${slice.value} (${slice.pct}%)`}</title>
                </path>
              ))}
              <circle cx={140} cy={125} r={42} fill="#09090b" />
            </svg>

            <ul className="space-y-2 text-xs">
              {pieSlices.map((slice) => (
                <li
                  key={slice.idx}
                  onMouseEnter={() => setHoveredIndex(slice.idx)}
                  onMouseLeave={() => setHoveredIndex(null)}
                  className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-3 py-2"
                >
                  <span className="flex items-center gap-2 text-zinc-200">
                    <span
                      className="h-2.5 w-2.5 rounded-sm"
                      style={{ backgroundColor: slice.color }}
                    />
                    {slice.label}
                  </span>
                  <span className="font-mono tabular-nums text-zinc-400">
                    {slice.value.toLocaleString()} ({slice.pct}%)
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <svg
            role="img"
            aria-label={component.title}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="h-64 w-full overflow-visible rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-2"
          >
            {yTicks.map((tick, idx) => {
              const y = yToPx(tick);
              return (
                <g key={idx}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={SVG_WIDTH - PAD.right}
                    y2={y}
                    stroke="#27272a"
                    strokeDasharray={idx === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={PAD.left - 8}
                    y={y + 4}
                    textAnchor="end"
                    fill="#71717a"
                    fontSize={10}
                  >
                    {formatTick(tick)}
                  </text>
                </g>
              );
            })}

            {yLabel ? (
              <text
                x={14}
                y={PAD.top + PLOT_H / 2}
                textAnchor="middle"
                fill="#a1a1aa"
                fontSize={10}
                transform={`rotate(-90 14 ${PAD.top + PLOT_H / 2})`}
              >
                {yLabel}
              </text>
            ) : null}

            {xLabel ? (
              <text
                x={PAD.left + PLOT_W / 2}
                y={SVG_HEIGHT - 4}
                textAnchor="middle"
                fill="#a1a1aa"
                fontSize={10}
              >
                {xLabel}
              </text>
            ) : null}

            {chartType === "bar" ? (
              data.map((row, rowIdx) => {
                const groupWidth = xStep * 0.72;
                const groupLeft = PAD.left + rowIdx * xStep + (xStep - groupWidth) / 2;
                let stackBaseline = 0;

                return (
                  <g
                    key={rowIdx}
                    onMouseEnter={() => setHoveredIndex(rowIdx)}
                    onMouseLeave={() => setHoveredIndex(null)}
                  >
                    {resolvedSeries.map((s, sIdx) => {
                      const val = toNumeric(row[s.key]);
                      if (stacked) {
                        const posVal = Math.max(0, val);
                        const yTop = yToPx(stackBaseline + posVal);
                        const yBottom = yToPx(stackBaseline);
                        stackBaseline += posVal;
                        return (
                          <rect
                            key={s.key}
                            x={groupLeft}
                            y={yTop}
                            width={Math.max(4, groupWidth)}
                            height={Math.max(1, yBottom - yTop)}
                            rx={2}
                            fill={s.resolvedColor}
                            opacity={hoveredIndex === null || hoveredIndex === rowIdx ? 0.92 : 0.45}
                          >
                            <title>{`${String(row[xKey] ?? rowIdx)} · ${s.label}: ${val}`}</title>
                          </rect>
                        );
                      }

                      const barW = Math.max(4, groupWidth / resolvedSeries.length - 2);
                      const x = groupLeft + sIdx * (barW + 2);
                      const yVal = yToPx(val);
                      const y = Math.min(yVal, zeroY);
                      const h = Math.max(1, Math.abs(zeroY - yVal));
                      return (
                        <rect
                          key={s.key}
                          x={x}
                          y={y}
                          width={barW}
                          height={h}
                          rx={2}
                          fill={s.resolvedColor}
                          opacity={hoveredIndex === null || hoveredIndex === rowIdx ? 0.92 : 0.45}
                        >
                          <title>{`${String(row[xKey] ?? rowIdx)} · ${s.label}: ${val}`}</title>
                        </rect>
                      );
                    })}
                    <text
                      x={PAD.left + rowIdx * xStep + xStep / 2}
                      y={SVG_HEIGHT - 20}
                      textAnchor="middle"
                      fill="#a1a1aa"
                      fontSize={10}
                    >
                      {String(row[xKey] ?? "")}
                    </text>
                  </g>
                );
              })
            ) : null}

            {chartType === "area" || chartType === "line" ? (
              <>
                {resolvedSeries.map((s, sIdx) => {
                  const cumulativeBefore = (rowIdx: number) => {
                    if (!stacked || chartType !== "area") return 0;
                    let sum = 0;
                    for (let k = 0; k < sIdx; k += 1) {
                      sum += Math.max(0, toNumeric(data[rowIdx][resolvedSeries[k].key]));
                    }
                    return sum;
                  };

                  const topPoints = data.map((row, rowIdx) => {
                    const base = cumulativeBefore(rowIdx);
                    const val = base + toNumeric(row[s.key]);
                    return { x: xCenter(rowIdx), y: yToPx(val), val };
                  });

                  const linePointsAttr = topPoints.map((p) => `${p.x},${p.y}`).join(" ");
                  const bottomPointsAttr =
                    chartType === "area"
                      ? [...data]
                          .map((_row, idx) => {
                            const revIdx = data.length - 1 - idx;
                            const base = cumulativeBefore(revIdx);
                            return `${xCenter(revIdx)},${yToPx(base)}`;
                          })
                          .join(" ")
                      : "";

                  return (
                    <g key={s.key}>
                      {chartType === "area" ? (
                        <polygon
                          points={`${linePointsAttr} ${bottomPointsAttr}`}
                          fill={s.resolvedColor}
                          fillOpacity={0.2}
                        />
                      ) : null}
                      <polyline
                        fill="none"
                        stroke={s.resolvedColor}
                        strokeWidth={2.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={linePointsAttr}
                      />
                      {topPoints.map((pt, rowIdx) => (
                        <circle
                          key={rowIdx}
                          cx={pt.x}
                          cy={pt.y}
                          r={hoveredIndex === rowIdx ? 5 : 3.5}
                          fill={s.resolvedColor}
                          stroke="#09090b"
                          strokeWidth={1.5}
                          onMouseEnter={() => setHoveredIndex(rowIdx)}
                          onMouseLeave={() => setHoveredIndex(null)}
                        >
                          <title>{`${String(data[rowIdx][xKey] ?? rowIdx)} · ${s.label}: ${pt.val}`}</title>
                        </circle>
                      ))}
                    </g>
                  );
                })}
                {data.map((row, rowIdx) => (
                  <text
                    key={rowIdx}
                    x={xCenter(rowIdx)}
                    y={SVG_HEIGHT - 20}
                    textAnchor="middle"
                    fill="#a1a1aa"
                    fontSize={10}
                  >
                    {String(row[xKey] ?? "")}
                  </text>
                ))}
              </>
            ) : null}

            {chartType === "scatter" ? (
              <>
                {resolvedSeries.map((s) =>
                  data.map((row, rowIdx) => {
                    const val = toNumeric(row[s.key]);
                    const cx = xCenter(rowIdx);
                    const cy = yToPx(val);
                    return (
                      <circle
                        key={`${s.key}-${rowIdx}`}
                        cx={cx}
                        cy={cy}
                        r={hoveredIndex === rowIdx ? 6 : 4.5}
                        fill={s.resolvedColor}
                        fillOpacity={0.85}
                        stroke="#09090b"
                        strokeWidth={1.5}
                        onMouseEnter={() => setHoveredIndex(rowIdx)}
                        onMouseLeave={() => setHoveredIndex(null)}
                      >
                        <title>{`${String(row[xKey] ?? rowIdx)} · ${s.label}: ${val}`}</title>
                      </circle>
                    );
                  }),
                )}
                {data.map((row, rowIdx) => (
                  <text
                    key={rowIdx}
                    x={xCenter(rowIdx)}
                    y={SVG_HEIGHT - 20}
                    textAnchor="middle"
                    fill="#a1a1aa"
                    fontSize={10}
                  >
                    {String(row[xKey] ?? "")}
                  </text>
                ))}
              </>
            ) : null}
          </svg>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {showLegend && chartType !== "pie" ? (
            <div className="flex flex-wrap items-center gap-3">
              {resolvedSeries.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5 text-zinc-300">
                  <span
                    className="h-2.5 w-2.5 rounded-sm"
                    style={{ backgroundColor: s.resolvedColor }}
                  />
                  {s.label}
                </span>
              ))}
            </div>
          ) : (
            <span />
          )}

          {activeDatum ? (
            <div
              data-testid={`chart-hover-${component.id}`}
              className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300"
            >
              {String(activeDatum[xKey] ?? "")}:{" "}
              {resolvedSeries
                .map((s) => `${s.label} ${String(activeDatum[s.key] ?? "—")}`)
                .join(" · ")}
            </div>
          ) : null}
        </div>
      </div>
    </ComponentFrame>
  );
}
