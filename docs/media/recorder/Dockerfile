# The gif recorder: Playwright's browser image plus ffmpeg, which turns the recorded frames into gifs.
FROM mcr.microsoft.com/playwright:v1.66.0-noble
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
