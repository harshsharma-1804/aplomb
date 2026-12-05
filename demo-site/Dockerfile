# The Nilgiri test website (static pages + the widget loader), for docker-compose.dokploy.yml.
# config.js (gateway address and deployment ID) is written by the nilgiri-seed service into the volume at
# /demo-config, so re-seeding never needs a rebuild. Build from demo-site/.
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY site/ /usr/share/nginx/html/
RUN rm -f /usr/share/nginx/html/config.js && mkdir -p /demo-config
