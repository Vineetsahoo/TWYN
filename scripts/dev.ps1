# Twyn Local Development Startup Script (PowerShell)

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "   Starting Twyn Local Development      " -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

# 1. Start Backend in separate window or job
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PSScriptRoot/../apps/api'; python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000"

# 2. Start Frontend
cd "$PSScriptRoot/../apps/web"
npm run dev
