"""Connect-time check of a provider's base URL (mirror of services/registry/src/urlPolicy.ts).

The registry checks URLs when they are saved; the runtime checks again before connecting, because a hostname
can be re-pointed at an internal address after it was saved (DNS rebinding).
"""

from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urlparse

from relay_runtime.config import get_settings

LOOPBACK_NAMES = {"localhost", "host.docker.internal"}


class UrlNotAllowed(ValueError):
    pass


def _classify(address: str) -> tuple[bool, bool]:
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    loopback = ip.is_loopback
    private = (ip.is_private or ip.is_link_local or ip.is_unspecified or ip.is_reserved) and not loopback
    if isinstance(ip, ipaddress.IPv4Address) and ip in ipaddress.ip_network("100.64.0.0/10"):
        private = True
    return loopback, private


async def check_provider_url(url: str) -> None:
    policy = get_settings().provider_url_policy
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise UrlNotAllowed("Base URL must start with https:// or http://")
    if policy == "any":
        return
    host = parsed.hostname
    if host.lower() in LOOPBACK_NAMES:
        addresses = ["127.0.0.1"]
    else:
        try:
            ipaddress.ip_address(host)
            addresses = [host]
        except ValueError:
            try:
                infos = await asyncio.to_thread(socket.getaddrinfo, host, None)
            except socket.gaierror:
                # Unresolvable now means the connection fails too (same resolver): nothing internal is reached,
                # and the provider chain moves on to the next provider.
                return
            addresses = sorted({info[4][0] for info in infos})
    for address in addresses:
        loopback, private = _classify(address.split("%")[0])
        if private:
            raise UrlNotAllowed(f"Base URL points to a private network address ({address})")
        if loopback and policy == "public-only":
            raise UrlNotAllowed("Base URL points to this machine, which is not allowed here")
    if policy == "public-only" and parsed.scheme != "https":
        raise UrlNotAllowed("Base URL must use https://")
