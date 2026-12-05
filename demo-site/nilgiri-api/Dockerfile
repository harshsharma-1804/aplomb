# Nilgiri's fictional policy API (standard library only), for docker-compose.dokploy.yml. Build from demo-site/nilgiri-api/.
FROM python:3.12-alpine
WORKDIR /app
COPY server.py customers.csv ./
USER nobody
EXPOSE 8000
CMD ["python", "-u", "server.py"]
