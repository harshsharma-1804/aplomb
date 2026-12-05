"""Tenant secrets: AES-256-GCM under RELAY_SECRETS_KEY, same format as services/registry/src/crypto.ts:
base64( nonce[12] | ciphertext | tag[16] ). Plaintext only ever lives in memory while building a client."""

from __future__ import annotations

import base64
import hashlib
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from relay_runtime.config import get_settings

_DEV_KEY = hashlib.sha256(b"relay-dev-secrets-key").digest()


def _key() -> bytes:
    raw = get_settings().secrets_key
    if not raw:
        return _DEV_KEY
    key = base64.b64decode(raw)
    if len(key) != 32:
        raise ValueError("RELAY_SECRETS_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)")
    return key


def encrypt_secret(plaintext: str) -> str:
    nonce = os.urandom(12)
    return base64.b64encode(nonce + AESGCM(_key()).encrypt(nonce, plaintext.encode(), None)).decode()


def decrypt_secret(token: str) -> str:
    raw = base64.b64decode(token)
    return AESGCM(_key()).decrypt(raw[:12], raw[12:], None).decode()
