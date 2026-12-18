@echo off
chcp 65001 >nul
title 토마곰 김프 대시보드 - exe 다시 만들기
cd /d "%~dp0"
echo  [1/3] 빌드용 가상환경 만드는 중...
if not exist ".buildenv\Scripts\python.exe" python -m venv .buildenv || goto :fail
echo  [2/3] PyInstaller 설치 중...
".buildenv\Scripts\python.exe" -m pip install -q --disable-pip-version-check pyinstaller || goto :fail
echo  [3/3] exe 만드는 중...
".buildenv\Scripts\python.exe" -m PyInstaller --noconfirm --clean --onefile --console ^
  --name "토마곰김프대시보드" --icon "%~dp0build\icon.ico" --version-file "%~dp0build\version_info.txt" ^
  --add-data "%~dp0app\web;web" --paths "%~dp0app" ^
  --distpath "%~dp0dist" --workpath "%~dp0build\work" --specpath "%~dp0build" ^
  "%~dp0app\tomagom.py" || goto :fail
echo.
echo  완료: dist\토마곰김프대시보드.exe
pause
exit /b 0
:fail
echo.
echo  실패했습니다. 위 메시지를 확인하세요. (파이썬 3.9 이상 필요)
pause
exit /b 1
