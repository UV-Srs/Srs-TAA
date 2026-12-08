import uvicorn
import os
import sys

if __name__ == "__main__":
    port = int(os.getenv("PORT", 8000))
    host = os.getenv("HOST", "0.0.0.0")
    print(f"Starting AI-Smart Scan Inspection Management System v2.0 on http://localhost:{port}")
    print("Press Ctrl+C to terminate.")
    # proxy_headers=False: uvicorn would otherwise silently believe X-Forwarded-For from 127.0.0.1 and rewrite the
    # client address before the app sees it. The app decides itself, from TRUSTED_PROXIES (see ratelimit.client_ip).
    uvicorn.run("backend.app.main:app", host=host, port=port, reload=False, proxy_headers=False)
