FROM node:22-slim
WORKDIR /app

# Install only runtime deps (devDeps like wrangler/nodemon are deploy-time only)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# server.js reads process.env.PORT and binds 0.0.0.0
ENV PORT=8080
EXPOSE 8080

CMD ["node", "server.js"]
