import httpx
from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/forecast")
STATIONS = {
    "boise": "https://api.weather.gov/gridpoints/BOI/133,86/forecast",
    "spokane": "https://api.weather.gov/gridpoints/OTX/140,90/forecast",
}


@router.get("/{town}")
async def forecast(town: str):
    station = STATIONS.get(town.lower())
    if station is None:
        raise HTTPException(404, "No forecast for that town")
    async with httpx.AsyncClient(timeout=10) as client:
        answer = await client.get(station)
    return answer.json()
