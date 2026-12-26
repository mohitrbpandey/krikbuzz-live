# Architecture

```text
Mobile/Web Client (React + Vite + PWA)
   |-- REST (Bearer JWT) --> FastAPI App (backend/app/main.py)
   |-- WS /ws?matchId&since --> MatchHub (in-memory queues + optional Redis pub/sub)
                                   |-- Ball Simulator (every 2.5s on "demo")
                                   |-- PostgreSQL / SQLite (users, matches, balls, predictions, chat_messages)
                                   '-- Background LLM Tasks (commentary, moderation, grounded Q&A, innings summary)
