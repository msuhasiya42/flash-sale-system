#!/bin/bash
# ============================================
# Reset Script
# ============================================
# Run this between stress tests to get a clean
# state. It resets both PostgreSQL and Redis.
#
# Usage: ./scripts/reset.sh
#   OR:  curl -X POST http://localhost:3000/reset
# ============================================

echo "🔄 Resetting Flash Sale System..."

# Reset PostgreSQL
echo "  Resetting database..."
docker exec flash-sale-postgres psql -U postgres -d flashsale -c "
  TRUNCATE orders RESTART IDENTITY;
  UPDATE products SET stock = 100 WHERE id = 1;
"

# Reset Redis
echo "  Flushing Redis..."
docker exec flash-sale-redis redis-cli FLUSHALL

echo "✅ Reset complete! Stock: 100, Orders: 0"
echo ""
echo "Verify: curl http://localhost:3000/stats"
