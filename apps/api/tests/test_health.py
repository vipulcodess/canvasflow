import unittest
from app.main import health


class TestHealth(unittest.TestCase):
    def test_health(self) -> None:
        self.assertEqual(health(), {"status": "ok", "service": "canvasflow-api"})


if __name__ == "__main__":
    unittest.main()
