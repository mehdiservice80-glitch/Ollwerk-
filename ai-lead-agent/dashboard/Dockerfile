ARG NGINX_IMAGE=nginx:alpine
FROM ${NGINX_IMAGE}
COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY index.html /usr/share/nginx/html/index.html
ENV AGENT_API_URL=http://agent:4000
# AGENT_API_KEY is intentionally not set here — docker-compose.yml injects
# the real value at container start (see the `dashboard` service's
# `environment:` block); it never lives in the image itself.
EXPOSE 80
