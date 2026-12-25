from fastapi import FastAPI

from service import forecast, preview

app = FastAPI(title="Event widgets")
app.include_router(preview.router)
app.include_router(forecast.router)
