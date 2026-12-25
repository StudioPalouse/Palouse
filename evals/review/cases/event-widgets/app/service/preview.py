import re

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter(prefix="/preview")
SUMMARY = re.compile(r"^SUMMARY:(.*)$", re.MULTILINE)


class Feed(BaseModel):
    calendar: str


@router.post("")
async def show(feed: Feed):
    async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
        answer = await client.get(feed.calendar)
    if answer.status_code != 200:
        raise HTTPException(422, f"The calendar answered: {answer.text[:2000]}")
    return {"events": SUMMARY.findall(answer.text)[:20]}
