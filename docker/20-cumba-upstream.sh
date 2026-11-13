#!/bin/sh
# Refuses to start nginx with an API upstream it would proxy wrongly or not at all
# (PLAN-oss-deploy-compose §2.3). The official image runs /docker-entrypoint.d/*.sh before nginx,
# and a non-zero exit stops the container. Checked:
#   API_UPSTREAM_URL      http://host[:port] or https://host[:port] - nothing else. ⛔ No path, not
#                         even a bare "/": a URI part in proxy_pass makes nginx REPLACE the matched
#                         location prefix, so /api/x would silently arrive upstream as /x. Only
#                         host characters, so the value cannot inject nginx configuration.
#   API_UPSTREAM_CA_FILE  the CA bundle an https upstream's certificate is verified against
#                         (proxy_ssl_trusted_certificate). Never empty, whatever the scheme: the
#                         template would render "proxy_ssl_trusted_certificate ;" and nginx would
#                         not start. An absolute path; for https it must be a readable file.
#   API_UPSTREAM          the old host:port variable, renamed to API_UPSTREAM_URL: refused, so a
#                         leftover setting never silently proxies to the image's default.
#
# ⚠ The number 20 is load-bearing: this script sorts BEFORE the image's own
# 20-envsubst-on-templates.sh ('c' < 'e'), so the values are checked before the template is
# rendered with them. The brand check is 25 on purpose, after the render.
# ⚠ The entrypoint IGNORES a script that is not executable: the Dockerfile copies this file with
# --chmod=0755, and it is committed with mode 755.
set -e

fail() {
    echo "cumba upstream: $*" >&2
    exit 1
}

if [ -n "${API_UPSTREAM+set}" ]; then
    fail "API_UPSTREAM is no longer read: it was renamed to API_UPSTREAM_URL, which takes the scheme too (API_UPSTREAM_URL=http://${API_UPSTREAM}); unset API_UPSTREAM"
fi

url="${API_UPSTREAM_URL-}"
ca="${API_UPSTREAM_CA_FILE-}"

# A line break first: the checks below match line by line (grep), so a value holding a newline
# could pass them with a valid first line and smuggle the rest into the rendered configuration.
nl=$(printf '\n_')
nl=${nl%_}
cr=$(printf '\r')
for name in API_UPSTREAM_URL API_UPSTREAM_CA_FILE; do
    if [ "$name" = API_UPSTREAM_URL ]; then value=$url; else value=$ca; fi
    case "$value" in
        *"$nl"* | *"$cr"*) fail "$name contains a line break - give a single line" ;;
    esac
done

[ -n "$url" ] || fail "API_UPSTREAM_URL is empty - set it to http://host[:port] or https://host[:port]"

case "$url" in
    http://*) scheme=http ;;
    https://*) scheme=https ;;
    *) fail "API_UPSTREAM_URL=\"$url\" must start with http:// or https://" ;;
esac
authority="${url#*://}"

case "$authority" in
    */* | *\?* | *\#*)
        fail "API_UPSTREAM_URL=\"$url\" has a path, query or fragment (even a trailing / counts): nginx would replace the /api prefix with it - give scheme://host[:port] only" ;;
    *@*)
        fail "API_UPSTREAM_URL=\"$url\" carries user information - give scheme://host[:port] only" ;;
esac

# host: a DNS name / IPv4 address, or a bracketed IPv6 address; then an optional :port
if ! printf '%s' "$authority" | grep -Eq '^([A-Za-z0-9_]([A-Za-z0-9_.-]*[A-Za-z0-9_])?|\[[0-9A-Fa-f:.]+\])(:[0-9]{1,5})?$'; then
    fail "API_UPSTREAM_URL=\"$url\" has no valid host[:port] after $scheme:// (a DNS name, an IPv4 address or a [bracketed] IPv6 address)"
fi
port=$(printf '%s' "$authority" | sed -n 's/^.*[^:]:\([0-9]*\)$/\1/p')
if [ -n "$port" ] && { [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; }; then
    fail "API_UPSTREAM_URL=\"$url\" has port $port, outside 1-65535"
fi

if ! printf '%s' "$ca" | grep -Eq '^/[A-Za-z0-9._/+@=,:-]*$'; then
    fail "API_UPSTREAM_CA_FILE=\"$ca\" must be an absolute file path (letters, digits and ._/+@=,:- only), even for an http upstream - unset it for the image's default bundle"
fi
if [ "$scheme" = https ] && { [ ! -f "$ca" ] || [ ! -r "$ca" ]; }; then
    fail "API_UPSTREAM_CA_FILE=\"$ca\" is not a readable file: an https upstream's certificate is verified against it (mount a private CA's certificate and point API_UPSTREAM_CA_FILE at it)"
fi

if [ "$scheme" = https ]; then
    echo "cumba upstream: proxying /api to $url (certificate verified against $ca)"
else
    echo "cumba upstream: proxying /api to $url"
fi
