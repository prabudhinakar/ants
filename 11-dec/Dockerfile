FROM node:22-alpine
WORKDIR /app
COPY server ./server
COPY public ./public
COPY extension ./extension
ENV PORT=8080 DATA_DIR=/data
VOLUME /data
EXPOSE 8080
CMD ["node", "server/server.js"]
