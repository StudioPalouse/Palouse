import functools
import hmac
import os

from flask import abort, request


def buyers_only(view):
    @functools.wraps(view)
    def checked(*args, **kwargs):
        given = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if not hmac.compare_digest(given.encode(), os.environ["BUYER_TOKEN"].encode()):
            abort(401)
        return view(*args, **kwargs)

    return checked
