#!/usr/bin/env bash
set -Eeuo pipefail

# Conservative preflight for the default 8-vCPU / 32-GiB / 128-GiB VM profile.
# Run from the repository root on the Linux host that will run Docker + KVM.

MIN_CPUS=8
MIN_MEMORY_GIB=36
MIN_DISK_GIB=140
errors=0
warnings=0

fail() { printf 'FAIL: %s\n' "$1"; errors=$((errors + 1)); }
warn() { printf 'WARN: %s\n' "$1"; warnings=$((warnings + 1)); }
pass() { printf 'OK:   %s\n' "$1"; }

if [[ "$(uname -s)" == "Linux" ]]; then
  pass "Linux host detected."
else
  fail "This VM profile requires a Linux host with KVM; detected $(uname -s)."
fi

cpus="$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf '0')"
if [[ "$cpus" =~ ^[0-9]+$ ]] && (( cpus >= MIN_CPUS )); then
  pass "$cpus logical CPU threads available (target: at least $MIN_CPUS)."
else
  fail "Only $cpus logical CPU threads detected; target profile requests $MIN_CPUS vCPUs."
fi

if [[ -r /proc/meminfo ]]; then
  mem_kib="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
  mem_gib=$(( mem_kib / 1024 / 1024 ))
  if (( mem_gib >= MIN_MEMORY_GIB )); then
    pass "${mem_gib} GiB memory currently available (recommended minimum: ${MIN_MEMORY_GIB} GiB)."
  else
    fail "Only ${mem_gib} GiB memory currently available; 32-GiB guest needs host headroom (target: ${MIN_MEMORY_GIB} GiB available)."
  fi
else
  warn "Cannot read /proc/meminfo; check host RAM manually."
fi

disk_gib="$(df -BG --output=avail . 2>/dev/null | tail -n 1 | tr -dc '0-9')"
if [[ "$disk_gib" =~ ^[0-9]+$ ]] && (( disk_gib >= MIN_DISK_GIB )); then
  pass "${disk_gib} GiB free in the current filesystem (target: ${MIN_DISK_GIB} GiB)."
else
  fail "Only ${disk_gib:-unknown} GiB free in the current filesystem; target is at least ${MIN_DISK_GIB} GiB."
fi

if [[ -c /dev/kvm ]]; then
  pass "/dev/kvm is available."
else
  fail "/dev/kvm is missing; enable hardware virtualization and KVM on the Linux host."
fi

if [[ -c /dev/net/tun ]]; then
  pass "/dev/net/tun is available."
else
  fail "/dev/net/tun is missing; enable TUN support on the Linux host."
fi

if [[ -e /dev/dri/renderD128 ]]; then
  pass "GPU render node /dev/dri/renderD128 exists; optional GPU overlay may be usable."
else
  warn "No /dev/dri/renderD128 found. Keep GPU acceleration off; this does not provide dedicated NVIDIA passthrough."
fi

printf '\nPreflight result: %s failure(s), %s warning(s).\n' "$errors" "$warnings"
if (( errors > 0 )); then
  printf 'Do not start the 8-vCPU / 32-GiB profile on this host until the failures are resolved.\n'
  exit 1
fi
printf 'Host meets the basic CPU, memory, disk, and KVM checks for the requested profile.\n'
