#!/usr/bin/env bash
set -u

cd "$(dirname "$0")/.." || exit 1

stamp=$(date +%Y%m%d-%H%M%S)
old_dir=data/output/an-inspector-parsed-parallel

if [ -d "$old_dir" ]; then
    mv "$old_dir" "$old_dir.baseline-$stamp"
    echo "Moved previous baseline to $old_dir.baseline-$stamp"
fi

old_start=$(date +%s)
echo "=== old pipeline: an-inspector-parsed-parallel ==="
npm start -- an-inspector-parsed-parallel > data/stage7-old.log 2>&1
old_status=$?
old_end=$(date +%s)
echo "old exit: $old_status ($((old_end - old_start))s)"

new_start=$(date +%s)
echo "=== new plan CLI ==="
npm run plan -- data/input/test.md --yes > data/stage7-new.log 2>&1
new_status=$?
new_end=$(date +%s)
echo "new exit: $new_status ($((new_end - new_start))s)"

new_run=$(ls -td data/runs/* 2>/dev/null | head -1)

echo "=== paths ==="
echo "old: $old_dir"
echo "new: ${new_run:-<none>}"

echo "=== old md files ==="
find "$old_dir" -maxdepth 1 -type f -name '*.md' -printf '%f\n' 2>/dev/null | sort

echo "=== new md files ==="
find "${new_run:-/nonexistent}/output" -maxdepth 1 -type f -name '*.md' -printf '%f\n' 2>/dev/null | sort

echo "=== md file diff ==="
old_list=$(mktemp)
new_list=$(mktemp)
find "$old_dir" -maxdepth 1 -type f -name '*.md' -printf '%f\n' 2>/dev/null | sort > "$old_list"
find "${new_run:-/nonexistent}/output" -maxdepth 1 -type f -name '*.md' -printf '%f\n' 2>/dev/null | sort > "$new_list"
diff -u "$old_list" "$new_list" || true
rm -f "$old_list" "$new_list"

echo "=== old usage ==="
cat "$old_dir/usage.json" 2>/dev/null || echo "<none>"

echo "=== new usage ==="
cat "${new_run:-/nonexistent}/usage.json" 2>/dev/null || echo "<none>"

echo "=== brief ==="
cat "${new_run:-/nonexistent}/brief.json" 2>/dev/null || echo "<none>"

echo "=== new plan tree ==="
grep -A40 '^Plan:' "${new_run:-/nonexistent}/log.txt" 2>/dev/null | head -60

echo "=== new flow markers ==="
grep -E '\[flow\]|\[op\]|Flow stopped|Flow completed' "${new_run:-/nonexistent}/log.txt" 2>/dev/null | head -80

echo "=== done ==="
