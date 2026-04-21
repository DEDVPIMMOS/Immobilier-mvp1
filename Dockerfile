FROM node:20-alpine

# ffmpeg via apk (Alpine) — instantané, mis en cache
RUN apk add --no-cache ffmpeg

WORKDIR /app

# Copier package.json en premier → couche npm cachée séparément du code
COPY package*.json ./
RUN npm install --omit=dev

# Copier le code source (seule couche qui change à chaque push)
ARG CACHE_BUST=v3
COPY . .

EXPOSE 3000

CMD ["node", "server.js"]
