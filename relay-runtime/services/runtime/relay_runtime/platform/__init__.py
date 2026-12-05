"""Multi-tenant data plane: how the runtime finds a tenant's agent and knowledge.

The registry (services/registry) writes tenants, agents, versions, channels and documents. The runtime only
reads published agent versions and searches knowledge, always inside one tenant's context, so Postgres
row-level security keeps tenants apart. It also runs the ingestion worker that chunks and embeds documents.
"""
