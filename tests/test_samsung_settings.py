"""Settings on a Samsung through the bridge: there is no app to open, so it presses the remote's Menu key
(bridge/samsung.py). It asked the TV for Android's com.android.tv.settings and nothing came up.

Run: python3 -m unittest tests/test_samsung_settings.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "bridge"))
import apps  # noqa: E402
import config  # noqa: E402
import samsung  # noqa: E402

SETTINGS = apps.BY_ID["settings"]["package"]


class SamsungSettingsTests(unittest.TestCase):
    def setUp(self):
        with patch.object(config, "DATA", tempfile.mkdtemp()):
            self.tv = samsung.SamsungTV({"id": "lounge", "name": "Lounge", "ip": "192.0.2.5"})
        self.tv.connected = True
        self.tv._key = AsyncMock()
        self.tv._launch_tizen = AsyncMock()

    def test_settings_presses_the_menu_key(self):
        asyncio.run(self.tv.launch_package(SETTINGS))
        self.tv._key.assert_awaited_once_with("KEY_MENU")
        self.tv._launch_tizen.assert_not_awaited()

    def test_settings_counts_as_open_without_asking_the_tv(self):
        self.tv._front = AsyncMock(side_effect=AssertionError("asked the TV"))
        self.assertEqual(asyncio.run(self.tv.wait_for_app({SETTINGS})), SETTINGS)


if __name__ == "__main__":
    unittest.main()
