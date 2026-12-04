#!/usr/bin/env python3
"""Offline smoke test for the Solana Perps Radar bot.

No token, no network: loads bot/fixture-board.json and checks the
formatting + lookup logic behind /top, /check and /farm, plus the
rate limit. Run from the bot/ directory:

  python3 test_format.py

Exit code 0 = all checks passed.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bot as botmod  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                       "fixture-board.json")

failures: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    status = "PASS" if condition else "FAIL"
    print(f"[{status}] {name}" + (f" — {detail}" if detail and not condition else ""))
    if not condition:
        failures.append(name)


def main() -> int:
    board = botmod.load_board(FIXTURE)
    check("fixture loads 6 rows", len(board["rows"]) == 6,
          f"got {len(board['rows'])}")
    check("rows sorted by rank", [r["rank"] for r in board["rows"]] == [1, 2, 3, 4, 5, 6])

    # --- lookup ------------------------------------------------------
    check("find by slug", botmod.find_protocol(board, "drift")["name"] == "Drift")
    check("find by name", botmod.find_protocol(board, "Jupiter Perps")["slug"] == "jupiter-perps")
    check("find case-insensitive", botmod.find_protocol(board, "ZETA")["name"] == "Zeta")
    check("find by substring", botmod.find_protocol(board, "adre")["name"] == "Adrena")
    check("find unknown -> None", botmod.find_protocol(board, "nosuchplace") is None)
    check("find empty -> None", botmod.find_protocol(board, "  ") is None)

    # --- /top --------------------------------------------------------
    top = botmod.format_top(board)
    check("/top names Jupiter Perps", "Jupiter Perps" in top)
    check("/top verdict FARM", "FARM" in top)
    check("/top profit per hour", "$1.80 per hour" in top)
    check("/top one plain reason", "Biggest perps volume" in top)
    check("/top points to /farm", "/farm jupiter-perps" in top)
    check("/top under Telegram limit", len(top) <= botmod.MAX_MESSAGE)
    # /top is the FARM row with the highest net per hour — NOT rank 1 by
    # implied value. Here rank 1 (Phoenix, $43/h) is out-earned by rank 4
    # (Bumpin, $97/h), so /top must name Bumpin, matching the web app.
    top_board = {"rows": [
        {"rank": 1, "slug": "phoenix-perp", "name": "Phoenix Perp", "verdict": "FARM",
         "net_per_hour_usd": 43.12, "net_usd": 78.91, "farm_steps": [],
         "farm": {"deposit_usd": 2050}, "token_odds": 0.34},
        {"rank": 4, "slug": "bumpin-trade", "name": "Bumpin Trade", "verdict": "FARM",
         "net_per_hour_usd": 97.15, "net_usd": 162.24, "farm_steps": [],
         "farm": {"deposit_usd": 1843}, "token_odds": 0.37},
    ]}
    top2 = botmod.format_top(top_board)
    check("/top picks highest net/hour FARM, not rank 1", "Bumpin Trade" in top2 and "Phoenix Perp" not in top2.split("\n")[0])
    check("/top shows the winner's profit", "$97.15 per hour" in top2)
    # No FARM rows: /top falls back to the highest net/hour overall.
    no_farm = {"rows": [
        {"rank": 1, "slug": "a", "name": "A", "verdict": "MARGINAL",
         "net_per_hour_usd": 5.0, "net_usd": 10.0, "farm_steps": [],
         "farm": {"deposit_usd": 100}, "token_odds": 0.3},
        {"rank": 2, "slug": "b", "name": "B", "verdict": "MARGINAL",
         "net_per_hour_usd": 8.0, "net_usd": 16.0, "farm_steps": [],
         "farm": {"deposit_usd": 100}, "token_odds": 0.3},
    ]}
    top3 = botmod.format_top(no_farm)
    check("/top without FARM falls back to highest net/hour", top3.split("\n")[0].endswith("B"))

    # --- /check ------------------------------------------------------
    card = botmod.format_check(board, "drift")
    check("/check verdict FARM", "FARM" in card)
    check("/check implied value", "$980K" in card)
    check("/check token odds", "55%" in card)
    check("/check P25-P75 range", "$550K" in card and "$1.5M" in card)
    check("/check net + per hour", "$318" in card and "$1.35 per hour" in card)
    check("/check plan summary present", "Plan in short:" in card)
    check("/check plan summary <= 5 lines",
          len(botmod._farm_summary_lines(botmod.find_protocol(board, "drift"))) <= 5)
    check("/check venue link", "https://app.drift.trade" in card)
    check("/check points to /farm", "/farm drift" in card)
    check("/check under Telegram limit", len(card) <= botmod.MAX_MESSAGE)

    skip_card = botmod.format_check(board, "flash")
    check("/check SKIP verdict", "SKIP" in skip_card)
    check("/check negative net shown", "-$18" in skip_card)

    unknown = botmod.format_check(board, "nosuchplace")
    check("/check unknown lists names",
          "don't know that place" in unknown and "Drift" in unknown)

    # --- /farm -------------------------------------------------------
    farm = botmod.format_farm(board, "jupiter-perps")
    jup = botmod.find_protocol(board, "jupiter-perps")
    check("/farm has 10 steps",
          all(f"{n}." in farm for n in range(1, 11)))
    check("/farm step cost + time shown", "$5, 5 min" in farm)
    total_cost = sum(s["cost_usd"] for s in jup["farm_steps"])
    total_min = sum(s["minutes"] for s in jup["farm_steps"])
    check("/farm total cost math", f"Total cost: ${total_cost:g}" in farm,
          f"expected ${total_cost:g}")
    check("/farm total time math", f"Total time: ~{total_min // 60}h" in farm
          or f"Total time: ~{total_min} min" in farm,
          f"expected {total_min} min")
    check("/farm expected net", "$432" in farm and "$1.80 per hour" in farm)
    check("/farm venue link", "https://jup.ag/perps" in farm)
    check("/farm under Telegram limit", len(farm) <= botmod.MAX_MESSAGE)

    # every fixture row: 10 steps, totals add up, card renders
    for row in board["rows"]:
        steps = row.get("farm_steps") or []
        check(f"row {row['slug']}: 10 farm steps", len(steps) == 10,
              f"got {len(steps)}")
        text = botmod.format_farm(board, row["slug"])
        check(f"row {row['slug']}: farm renders", len(text) > 200)

    # --- money formatting --------------------------------------------
    check("fmt_usd 1.45M", botmod.fmt_usd(1450000) == "$1.45M")
    check("fmt_usd 820M", botmod.fmt_usd(820000000) == "$820M")
    check("fmt_usd 980K", botmod.fmt_usd(980000) == "$980K")
    check("fmt_usd negative", botmod.fmt_usd(-18) == "-$18")
    check("fmt_money cents", botmod.fmt_money(1.8) == "$1.80")
    check("fmt_money whole", botmod.fmt_money(432) == "$432")
    check("fmt_minutes hours", botmod.fmt_minutes(167) == "~2h 47m")
    check("fmt_minutes short", botmod.fmt_minutes(30) == "~30 min")

    # --- rate limit (pure logic, temp state file) --------------------
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        botmod.RATE_LIMIT_PATH = os.path.join(tmp, "ratelimit.json")
        now = 1_700_000_000.0
        check("ratelimit: first check allowed",
              botmod.check_ratelimit(123, now) is None)
        botmod.record_check(123, now)
        refusal = botmod.check_ratelimit(123, now + 30)
        check("ratelimit: cooldown blocks second check",
              refusal is not None and "wait" in refusal.lower())
        check("ratelimit: allowed after cooldown",
              botmod.check_ratelimit(123, now + 61) is None)
        for i in range(49):
            botmod.record_check(123, now + 61 + i * 61)
        check("ratelimit: daily cap blocks 51st check",
              botmod.check_ratelimit(123, now + 61 + 49 * 61 + 61) is not None)
        check("ratelimit: other chat unaffected",
              botmod.check_ratelimit(999, now) is None)

    # --- help / start -------------------------------------------------
    check("/help lists all commands",
          all(c in botmod.HELP_TEXT for c in ("/top", "/check", "/farm", "/help")))
    check("/start is plain English, no jargon",
          "perps" in botmod.START_TEXT.lower() and "FARM" not in botmod.START_TEXT)

    print()
    if failures:
        print(f"FAILED: {len(failures)} check(s): {', '.join(failures)}")
        return 1
    print("All checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
