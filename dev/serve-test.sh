#!/usr/bin/env bash
# Serves a copy of the website that uses dev/mock.js (fake sample data) instead of the real database.
# Open http://localhost:8093/test.html?role=admin  (or ?role=staff). Nothing here is published.
set -e
cd "$(dirname "$0")/.."
./build-site.sh >/dev/null
rm -rf dev/test-site && cp -r site dev/test-site && cp dev/mock.js dev/test-site/
sed 's#<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>#<script src="mock.js"></script>#' \
  dev/test-site/index.html > dev/test-site/test.html
echo "Test site: http://localhost:8093/test.html?role=admin"
exec python3 -m http.server 8093 --bind 127.0.0.1 --directory dev/test-site
