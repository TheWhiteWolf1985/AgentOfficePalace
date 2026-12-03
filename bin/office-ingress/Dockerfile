FROM node:22-trixie-slim AS dependencies
WORKDIR /opt/adapter
COPY package.json pnpm-lock.yaml ./
RUN npm install --global pnpm@11.25.0 && pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:22-trixie-slim
WORKDIR /opt/adapter
COPY --from=dependencies /opt/adapter/node_modules ./node_modules
COPY package.json server.mjs ./
USER node
EXPOSE 4620
HEALTHCHECK --interval=10s --timeout=3s --start-period=3s --retries=2 CMD ["node", "-e", "fetch('http://127.0.0.1:4620/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["node", "/opt/adapter/server.mjs"]
