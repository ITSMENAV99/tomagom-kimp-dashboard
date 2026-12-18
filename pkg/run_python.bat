@echo off
chcp 65001 >nul
title 토마곰 김프 대시보드 (파이썬 실행)
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo.
    echo  파이썬이 설치돼 있지 않습니다.
    echo  https://www.python.org/downloads/ 에서 설치하세요.
    echo  설치 첫 화면에서 "Add python.exe to PATH" 를 꼭 체크하세요.
    echo.
    pause
    exit /b 1
  )
  py -3 -u app\tomagom.py
) else (
  python -u app\tomagom.py
)
pause
