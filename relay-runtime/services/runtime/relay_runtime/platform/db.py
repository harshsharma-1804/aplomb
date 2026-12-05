"""Postgres pool. Every tenant query runs in a transaction that first sets `app.workspace_id` (RLS)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import asyncpg
from pgvector.asyncpg import register_vector

from relay_runtime.config import get_settings

_pool: asyncpg.Pool | None = None


async def _init_connection(conn: asyncpg.Connection) -> None:
    await register_vector(conn)


async def pool() -> asyncpg.Pool:
    global _pool
    if _pool is None:
        _pool = await asyncpg.create_pool(get_settings().database_url, min_size=1, max_size=10, init=_init_connection)
    return _pool


async def close() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


@asynccontextmanager
async def tenant(workspace_id: str) -> AsyncIterator[asyncpg.Connection]:
    """A connection that can only see and change rows of `workspace_id`."""
    async with (await pool()).acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.workspace_id', $1, true)", str(workspace_id))
        yield conn


@asynccontextmanager
async def no_tenant() -> AsyncIterator[asyncpg.Connection]:
    """For the SECURITY DEFINER lookups that happen before the tenant is known (widget key, phone, queue)."""
    async with (await pool()).acquire() as conn, conn.transaction():
        yield conn
