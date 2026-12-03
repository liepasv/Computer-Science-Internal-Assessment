#!/usr/bin/env python3
"""Works out how often the tests of randomness would fail by chance.

A test of a random shuffle cannot expect one fixed result, so tests S10
and F4 accept a range of results. This script calculates how likely a
correct (fair) shuffle is to fall outside each range, which is the chance
of a false failure, and how often the earlier version of test F3 failed
although the program was correct.

    python3 tools/random_test_odds.py
"""

import csv
import math
import os
from collections import Counter
from fractions import Fraction

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def s10_shuffle_counts(shuffles=60000, orders=6, tolerance=500):
    """S10: [1, 2, 3] is shuffled 60,000 times. The number of times one
    order appears is binomial with n = 60,000 and p = 1/6."""
    p = 1 / orders
    mean = shuffles * p
    sd = math.sqrt(shuffles * p * (1 - p))
    z = tolerance / sd
    one_count_outside = math.erfc(z / math.sqrt(2))        # both tails of the normal curve
    any_count_outside = orders * one_count_outside         # upper bound for the 6 counts
    print("S10  mean %d, standard deviation %.1f" % (mean, sd))
    print("     tolerance ±%d = %.2f standard deviations" % (tolerance, z))
    print("     chance that a fair shuffle fails: below %.1e (once in %s runs)"
          % (any_count_outside, format(round(1 / any_count_outside), ",")))
    old = 300 / sd
    print("     the earlier tolerance ±300 = %.2f standard deviations: fails by chance once in %d runs"
          % (old, round(1 / (orders * math.erfc(old / math.sqrt(2))))))


def f4_first_questions(bank=221, sessions=20, at_least=10):
    """F4: the first question of 20 sessions. With a fair shuffle each of
    the 221 questions is equally likely to be first. ways[d] is the
    probability of having seen d different first questions so far."""
    ways = [Fraction(0)] * (sessions + 1)
    ways[0] = Fraction(1)
    for _ in range(sessions):
        new = [Fraction(0)] * (sessions + 1)
        for d, pr in enumerate(ways):
            if pr == 0:
                continue
            new[d] += pr * Fraction(d, bank)                 # a question seen before
            if d < sessions:
                new[d + 1] += pr * Fraction(bank - d, bank)  # a new question
        ways = new
    fail = sum(ways[:at_least])
    expected = sum(d * pr for d, pr in enumerate(ways))
    print("F4   expected number of different first questions in %d sessions: %.1f" % (sessions, float(expected)))
    print("     chance of fewer than %d with a fair shuffle: %.1e" % (at_least, float(fail)))
    print("     chance that two given sessions start with the same question: 1 in %d" % bank)


def f3_same_text(session=30):
    """Earlier version of F3: it recognised a question by its text only.
    Questions that share their text (and differ in picture and options)
    made it report a repeat whenever two of them fell into one session."""
    path = os.path.join(ROOT, "database", "db.en.csv")
    with open(path, encoding="utf-8-sig", newline="") as f:
        texts = [r["question"] for r in csv.DictReader(f)]
    n = len(texts)
    groups = [c for c in Counter(texts).values()]
    shared = sum(c for c in groups if c > 1)

    # Probability that a session of 30 holds at most one question from every
    # group of equal texts: count the ways with a polynomial in the session size
    ways = [0] * (session + 1)
    ways[0] = 1
    for c in groups:
        new = ways[:]
        for k in range(session):
            new[k + 1] += ways[k] * c
        ways = new
    no_clash = Fraction(ways[session], math.comb(n, session))
    print("F3   %d of the %d questions in db.en.csv share their text with another question" % (shared, n))
    print("     chance that a session of %d holds two of them with the same text: %.1f%%"
          % (session, 100 * float(1 - no_clash)))


def f19_edited_question(bank=221, session=30, sessions=150):
    """F19 plays sessions until one edited question appears. A session of 30
    out of 221 questions leaves it out with a chance of 191/221."""
    miss_one = Fraction(bank - session, bank)
    print("F19  chance that one session does not show a given question: %.1f%%" % (100 * float(miss_one)))
    print("     chance that none of %d sessions shows it: %.1e" % (sessions, float(miss_one ** sessions)))
    print("     (with the earlier limit of 40 sessions: %.2f%%)" % (100 * float(miss_one ** 40)))


if __name__ == "__main__":
    s10_shuffle_counts()
    f4_first_questions()
    f3_same_text()
    f19_edited_question()
