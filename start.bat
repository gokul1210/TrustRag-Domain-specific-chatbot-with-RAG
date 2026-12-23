@echo off
cd /d "%~dp0"
where ollama >nul 2>nul || (echo Install Ollama from https://ollama.com and run this again. & pause & exit /b 1)
where python >nul 2>nul || (echo Install Python from https://python.org with "Add to PATH" ticked. & pause & exit /b 1)
if "%LLM_MODEL%"=="" set LLM_MODEL=llama3.2
if "%EMBED_MODEL%"=="" set EMBED_MODEL=nomic-embed-text
ollama pull %LLM_MODEL% || goto fail
ollama pull %EMBED_MODEL% || goto fail
if not exist .venv python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt || goto fail
if not exist frontend\dist\index.html (
  where npm >nul 2>nul && (
    pushd frontend
    call npm install && call npm run build
    popd
  )
)
echo Starting TrustRAG at http://localhost:8000 (Swagger docs: http://localhost:8000/docs)
.venv\Scripts\python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000
:fail
pause
