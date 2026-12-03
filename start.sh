#!/usr/bin/env bash
# Starts the EPOCH Team Management Tool on port 8080
cd "$(dirname "$0")"
IP=$(hostname -I | awk '{print $1}')
echo "EPOCH Team Management is running (press Ctrl+C to stop)"
echo "  On this computer:                  http://localhost:8080"
echo "  On a phone on the same Wi-Fi:      http://$IP:8080"
(sleep 1 && xdg-open http://localhost:8080 >/dev/null 2>&1) &
python3 -m http.server 8080 --bind 0.0.0.0
