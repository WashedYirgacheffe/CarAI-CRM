#!/usr/bin/env bash
# 每日备份：数据库 + 上传文件（含邮件附件）+ WhatsApp 登录凭证，保存在 /opt/crm/backups，保留 14 天。
# 产品图片、邮件附件、WhatsApp 媒体配置 OSS 后存在 OSS 上，不在这里备份。
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="${BACKUP_DIR:-/opt/crm/backups}"
STAMP=$(date +%Y%m%d-%H%M)
PROJECT="${COMPOSE_PROJECT_NAME:-$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g')}"
UPLOADS_VOL="${PROJECT}_uploads"
WHATSAPP_VOL="${PROJECT}_whatsapp"

mkdir -p "$DIR"
DUMP_TMP="$DIR/db-$STAMP.dump.tmp"
DUMP_FILE="$DIR/db-$STAMP.dump"
docker compose exec -T postgres pg_dump -U crm -d cheche_crm -Fc > "$DUMP_TMP"
if [ ! -s "$DUMP_TMP" ]; then
  rm -f "$DUMP_TMP"
  echo "backup failed: empty database dump" >&2
  exit 1
fi
mv "$DUMP_TMP" "$DUMP_FILE"

if docker volume inspect "$UPLOADS_VOL" >/dev/null 2>&1; then
  docker run --rm -v "${UPLOADS_VOL}:/data:ro" -v "$DIR":/out alpine tar czf "/out/uploads-$STAMP.tgz" -C /data .
fi
# WhatsApp 登录凭证（丢失只需重新登录）
if docker volume inspect "$WHATSAPP_VOL" >/dev/null 2>&1; then
  docker run --rm -v "${WHATSAPP_VOL}:/data:ro" -v "$DIR":/out alpine tar czf "/out/whatsapp-$STAMP.tgz" -C /data . || true
fi

# 确认本次数据库备份成功且非空后，再清理 14 天前的历史备份
find "$DIR" -type f -mtime +14 -delete
echo "backup ok: $STAMP (project=$PROJECT)"

