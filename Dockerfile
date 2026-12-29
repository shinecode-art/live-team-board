FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV HOST=0.0.0.0 PORT=7860 DATA_DIR=/tmp/data BOARDS_PER_HOUR=300
USER node
EXPOSE 7860
CMD ["node", "server/main.ts"]
