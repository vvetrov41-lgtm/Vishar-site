#!/usr/bin/env bash
# Public tools only. Run on hosted Ubuntu 24.04 before any production credentials.
set -euo pipefail
umask 077
[[ $# -eq 0 || ( $# -eq 1 && "$1" = --probe-only ) ]]
probe_only=false
[[ $# -eq 0 ]] || probe_only=true
. /etc/os-release
[[ "$ID" = ubuntu && "$VERSION_CODENAME" = noble && "$(uname -m)" = x86_64 ]]
: "${RUNNER_TEMP:?Required runner temp directory}"
tools="$RUNNER_TEMP/crm-backup-tools"
mkdir -m 700 "$tools"

# Official PostgreSQL Apt repository. Ubuntu 24.04's default archive has PG16,
# not the PG17 client required by the production PostgreSQL 17 snapshot.
# https://www.postgresql.org/download/linux/ubuntu/
curl --fail --silent --show-error --proto '=https' --tlsv1.2 --max-time 30 \
  'https://www.postgresql.org/media/keys/ACCC4CF8.asc' -o "$tools/pgdg.asc"
printf '%s  %s\n' '0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76' 'pgdg.asc' | (cd "$tools" && sha256sum -c -) >/dev/null
mkdir -m 700 "$tools/gpg"
GNUPGHOME="$tools/gpg" gpg --batch --show-keys --with-colons "$tools/pgdg.asc" > "$tools/pgdg-key-info"
mapfile -t fingerprints < <(awk -F: '$1=="pub" {primary=1; next} $1=="fpr" && primary {print $10; primary=0}' "$tools/pgdg-key-info")
[[ ${#fingerprints[@]} = 1 && "${fingerprints[0]}" = B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 ]]
keyring=/etc/apt/keyrings/vishar-postgresql-pgdg.asc
source=/etc/apt/sources.list.d/vishar-backup-pgdg.sources
[[ ! -e "$keyring" && ! -e "$source" ]]
sudo install -d -m 0755 /etc/apt/keyrings
sudo install -m 0644 "$tools/pgdg.asc" "$keyring"
cat > "$tools/pgdg.sources" <<EOF
Types: deb
URIs: https://apt.postgresql.org/pub/repos/apt
Suites: noble-pgdg
Components: main
Architectures: amd64
Signed-By: $keyring
EOF
sudo install -m 0644 "$tools/pgdg.sources" "$source"
# Never relax APT signature enforcement. Install the exact selected signed PG17
# client package (and dependencies); no PostgreSQL server or general upgrade.
apt_security=(-o Acquire::AllowInsecureRepositories=false -o Acquire::AllowDowngradeToInsecureRepositories=false -o APT::Get::AllowUnauthenticated=false)
sudo apt-get "${apt_security[@]}" update -qq >/dev/null
candidate="$(apt-cache policy postgresql-client-17 | awk '/^[[:space:]]*Candidate:/{print $2; exit}')"
[[ "$candidate" == 17.*pgdg24.04* ]]
sudo apt-get "${apt_security[@]}" install -y --no-install-recommends "postgresql-client-17=$candidate" >/dev/null
[[ "$(dpkg-query -W -f='${Version}' postgresql-client-17)" = "$candidate" ]]
for binary in psql pg_dump pg_dumpall; do
  path="/usr/lib/postgresql/17/bin/$binary"
  [[ -x "$path" ]]
  "$path" --version | grep -Eq "^$binary \\(PostgreSQL\\) 17\\."
done
printf 'Verified signed PGDG PG17 client: %s\n' "$candidate"

# Existing reviewed public age tools are needed only for a transfer.
if [[ "$probe_only" = false ]]; then
  # Existing reviewed, pinned public age and Supabase CA bytes.
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --tlsv1.2 --max-time 90 \
    'https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz' -o "$tools/age.tar.gz"
  echo '63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  age.tar.gz' | (cd "$tools" && sha256sum -c -) >/dev/null
  tar -xzOf "$tools/age.tar.gz" age/age > "$tools/age"
  chmod 700 "$tools/age"
  echo '6626cb0c408c915ed7a0142e07a372407b7026acc851ae9850bdfed17f5707af  age' | (cd "$tools" && sha256sum -c -) >/dev/null
fi
curl --fail --silent --show-error --proto '=https' --tlsv1.2 --max-time 30 \
  'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt' -o "$tools/prod-ca-2021.crt"
echo '700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7  prod-ca-2021.crt' | (cd "$tools" && sha256sum -c -) >/dev/null
printf 'Pinned Supabase CA verified\n'
[[ "$probe_only" = true ]] || printf 'Pinned age verified\n'
