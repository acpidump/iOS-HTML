FROM node:22-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npx playwright install --with-deps chromium && rm -rf /var/lib/apt/lists/*
COPY server.js ios26-demo.html ./
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["node", "server.js"]
