#!/bin/bash

set -e

echo "=== PUBG Death Note - 完整构建脚本 ==="
echo ""

echo "[1/6] 安装后端依赖..."
npm install
echo "  ✓ 后端依赖安装完成"

echo "[2/6] 构建后端..."
npx prisma generate
npm run build
echo "  ✓ 后端构建完成"

echo "[3/6] 安装管理端依赖..."
cd frontend
npm install
cd ..
echo "  ✓ 前端依赖安装完成"

echo "[4/6] 构建管理端（→ public/）..."
cd frontend
npm run build
cd ..
echo "  ✓ 管理端构建完成"

echo "[5/6] 安装客户端依赖（uni-app）..."
cd client-uni
npm install
cd ..
echo "  ✓ 客户端依赖安装完成"

echo "[6/6] 构建客户端 H5（→ public/n/）..."
cd client-uni
npm run build:h5:server
cd ..
echo "  ✓ 客户端 H5 构建完成（抖音小程序用 npm run build:client:douyin）"

echo ""
echo "=== 构建完成 ==="
echo ""
echo "启动服务："
echo "  npm run start:prod"
