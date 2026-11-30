"""Unit tests for the router polling logic."""

import types
import unittest
from unittest import mock

from sagemcom_watcher import watcher


class FakeSagemcomClient:
    """Mimics SagemcomClient, which closes the session it is given on exit."""

    def __init__(self, *args: object, session, **kwargs: object) -> None:
        self.session = session

    async def __aenter__(self) -> "FakeSagemcomClient":
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.session.close()

    async def login(self) -> None:
        if self.session.closed:
            raise RuntimeError("Session is closed")

    async def get_value_by_xpath(self, xpath: str) -> dict:
        return {"Device": {"Foo": 1}}

    async def logout(self) -> None:
        return None


class TestFetchRouterInfo(unittest.IsolatedAsyncioTestCase):
    """Test suite for fetch_router_info."""

    async def test_consecutive_polls_are_all_recorded(self) -> None:
        """Every poll must work, even though the client closes its HTTP session."""
        config = types.SimpleNamespace(
            ROUTER_HOST="192.0.2.1",
            ROUTER_USERNAME="admin",
            ROUTER_PASSWORD="secret",
            ROUTER_ENCRYPTION=None,
        )
        store = mock.Mock()

        with mock.patch.object(watcher, "SagemcomClient", FakeSagemcomClient):
            for _ in range(3):
                await watcher.fetch_router_info(config, store)

        self.assertEqual(store.add_entry.call_count, 3)


if __name__ == "__main__":
    unittest.main()
