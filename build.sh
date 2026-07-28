#!/bin/bash

set -e

echo "=== PUBG Death Note - 完整构建脚本 ==="
echo ""

echo "[1/4] 安装后端依赖..."
npm install
echo "  ✓ 后端依赖安装完成"

echo "[2/4] 构建后端..."
npx prisma generate
npm run build
echo "  ✓ 后端构建完成"

echo "[3/4] 安装前端依赖..."
cd frontend
npm install
cd ..
echo "  ✓ 前端依赖安装完成"

echo "[4/4] 构建前端..."
cd frontend
npm run build
cd ..
echo "  ✓ 前端构建完成"

echo ""
echo "=== 构建完成 ==="
echo ""
echo "启动服务："
echo "  npm run start:prod"
