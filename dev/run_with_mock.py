"""대시보드를 가짜 한국투자증권 서버(dev/mock_kis.py)에 붙여 실행. 테스트 전용.

    python dev/mock_kis.py          # 창 1: 가짜 서버 (127.0.0.1:18443 REST, :18421 웹소켓)
    python dev/run_with_mock.py     # 창 2: 대시보드 (http://localhost:9393)

설정 → 실시간 달러선물에 테스트 키 PSTESTKEY0000 / TESTSECRET9999 를 넣고 켜면
'실시간 수신 중'이 떠야 정상. 이 키는 data/settings.json 에 저장되니 실사용 data 폴더에서는 돌리지 말 것.
인자로 app 폴더 경로를 줄 수 있음 (기본: 이 파일 기준 ../app).
"""
import os
import sys

app = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
sys.path.insert(0, app)
import kis  # noqa: E402

kis.REST["real"] = "http://127.0.0.1:18443"
kis.WS["real"] = ("127.0.0.1", 18421)
sys.argv = [os.path.join(app, "tomagom.py")]
import tomagom  # noqa: E402

tomagom.main()
