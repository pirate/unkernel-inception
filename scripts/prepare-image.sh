#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if [ ! -x /rootfs/usr/bin/chromium ]; then
    apt-get update -qq
    apt-get install -y -qq erofs-utils ca-certificates
    fsck.erofs --extract=/rootfs /work/build/debian-base.erofs
    cp /etc/resolv.conf /rootfs/etc/resolv.conf
    printf '#!/bin/sh\nexit 101\n' > /rootfs/usr/sbin/policy-rc.d
    chmod +x /rootfs/usr/sbin/policy-rc.d
    chroot /rootfs apt-get update -qq
    chroot /rootfs apt-get install -y --no-install-recommends chromium libegl1 libegl-mesa0 libva2 libva-drm2 fonts-liberation dbus-daemon python3
fi
# This directory is generated entirely from dist; clear old wrappers and hashed
# assets so they cannot survive an update inside a nested guest.
rm -rf /rootfs/opt/unkernel/site
mkdir -p /rootfs/opt/unkernel/site
cp /work/server.py /rootfs/opt/unkernel/server.py
# The disk is served from /dev/wda. Copying it into itself would make every
# rebuild larger and impose a finite nesting depth before the runtime even starts.
tar -C /work/dist --exclude=debian.erofs --exclude='*.br' --exclude='*.zst' -cf - . | tar -C /rootfs/opt/unkernel/site -xf -
chroot /rootfs dpkg-query -W > /work/build/packages.txt
chroot /rootfs apt-get clean
rm -f /rootfs/usr/sbin/policy-rc.d /rootfs/var/lib/dbus/machine-id /rootfs/etc/machine-id
# Unkernel's flat vmalloc cannot satisfy the LZ4 decoder's page mappings.
# Use the same Zstandard cluster size as the upstream Debian image.
mkfs.erofs --quiet -zzstd,level=6 -C131072 -L kwroot /work/build/debian.erofs.tmp /rootfs
mv /work/build/debian.erofs.tmp /work/dist/debian.erofs
ls -lh /work/dist/debian.erofs
