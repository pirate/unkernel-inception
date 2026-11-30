#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build dist
if [ ! -f build/debian-base.erofs ]; then
    curl -fL https://github.com/pithings/unkernel/releases/download/v0.3.0-261129-61519ce/debian.erofs -o build/debian-base.erofs
fi
python3 - <<'PY'
import hashlib
from pathlib import Path
assert hashlib.sha256(Path('build/debian-base.erofs').read_bytes()).hexdigest() == '3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450'
PY
test -f dist/desktop.html
# Keep the prepared root in a disposable build container so UI iterations only
# repack the image, rather than reinstalling Chromium for each CSS adjustment.
if ! docker inspect unkernel-build >/dev/null 2>&1; then
    docker run --name unkernel-build --platform linux/arm64 -d -v "$PWD:/work" debian:trixie-slim sleep infinity
fi
docker start unkernel-build >/dev/null
docker exec unkernel-build bash /work/scripts/prepare-image.sh
