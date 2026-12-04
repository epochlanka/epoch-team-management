#!/usr/bin/env bash
# Copies only the files the website needs into ./site (for Netlify Drop, Vercel, etc.)
cd "$(dirname "$0")"
rm -rf site && mkdir -p site
cp -r index.html manifest.webmanifest sw.js css js images site/
echo "Website files are ready in: $(pwd)/site"
