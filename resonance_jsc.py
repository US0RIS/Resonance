"""JavaScriptCore challenge solver for yt-dlp on iOS.

YouTube hides stream URLs behind small JavaScript puzzles ("n" and signature challenges).
yt-dlp solves them with its EJS solver script, normally run in Deno/Node/Bun/QuickJS as a
separate process. iOS apps may not launch processes, but every iPhone has JavaScriptCore
built in. The Resonance app exposes a C function that evaluates a script in a fresh
JSContext and returns what it printed; this module registers a yt-dlp challenge provider
that runs the exact same EJS solver through it.

The evaluator is handed over as raw function pointers in the environment
(RESONANCE_JSEVAL_PTR / RESONANCE_FREE_PTR), set by the Swift host before Python starts.
Tests can call set_evaluator() with any callable str -> str instead.
"""
from __future__ import annotations

import ctypes
import os

from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP
from yt_dlp.extractor.youtube.jsc.provider import (
    JsChallengeProvider,
    JsChallengeProviderError,
    JsChallengeRequest,
    register_preference,
    register_provider,
)

_EVAL = [None]

# console.log → collected lines; the script's completion value is everything it printed.
_PRELUDE = (
    "var __rout=[];var console={log:function(){__rout.push(Array.prototype.map.call(arguments,String).join(' '))},"
    "error:function(){},warn:function(){},info:function(){},debug:function(){}};\n"
)
_EPILOGUE = "\n;__rout.join('\\n')"


def set_evaluator(fn):
    """fn(script: str) -> str (the script's completion value, or a JSON error object)."""
    _EVAL[0] = fn


def _native_evaluator():
    ptr = int(os.environ.get("RESONANCE_JSEVAL_PTR", "0") or 0)
    fptr = int(os.environ.get("RESONANCE_FREE_PTR", "0") or 0)
    if not ptr:
        return None
    proto = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_char_p)
    ev = proto(ptr)
    free = ctypes.CFUNCTYPE(None, ctypes.c_void_p)(fptr) if fptr else None

    def run(script):
        out = ev(script.encode("utf-8"))
        if not out:
            raise JsChallengeProviderError("JavaScriptCore returned nothing")
        try:
            return ctypes.string_at(out).decode("utf-8", "replace")
        finally:
            if free:
                free(out)
    return run


def available():
    if _EVAL[0] is None:
        _EVAL[0] = _native_evaluator()
    return _EVAL[0] is not None


@register_provider
class JavaScriptCoreJCP(EJSBaseJCP):
    PROVIDER_NAME = "javascriptcore"
    JS_RUNTIME_NAME = "javascriptcore"
    PROVIDER_VERSION = "1.0.0"
    BUG_REPORT_LOCATION = "Resonance (local app)"

    @property
    def runtime_info(self):   # no external runtime binary; JavaScriptCore is part of iOS
        return None

    def is_available(self, /) -> bool:
        return available() and self._available

    def _run_js_runtime(self, stdin: str, /) -> str:
        if not available():
            raise JsChallengeProviderError("JavaScriptCore bridge not connected")
        self.logger.debug("Solving JS challenges with JavaScriptCore")
        out = _EVAL[0](_PRELUDE + stdin + _EPILOGUE)
        if out.startswith('{"type":"error"') or out.startswith("__JSC_ERROR__"):
            raise JsChallengeProviderError(f"JavaScriptCore: {out[:300]}")
        # the solver prints exactly one JSON line; anything before it is noise
        lines = [ln for ln in out.splitlines() if ln.strip().startswith("{")]
        return lines[-1] if lines else out


@register_preference(JavaScriptCoreJCP)
def _preference(provider: JsChallengeProvider, requests: list[JsChallengeRequest]) -> int:
    return 1100   # above every subprocess runtime: it's in-process and always present on iOS
