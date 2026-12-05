#!/usr/bin/env bash
# Copies only the files the website needs into ./site (for Netlify Drop, Vercel, etc.)
cd "$(dirname "$0")"
rm -rf site && mkdir -p site
cp -r index.html manifest.webmanifest sw.js css js images site/
V="local-$(date +%s)"
sed -i "s/__VERSION__/$V/g" site/index.html
echo "{\"version\":\"$V\"}" > site/version.json
echo "Website files are ready in: $(pwd)/site"
