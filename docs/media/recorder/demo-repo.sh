#!/bin/sh
# The demo repo the gifs are recorded on, built at $1: a tiny Python shop with a cart on main, and a branch
# `coupons` (checked out) that adds coupons in two commits. Made fresh on every recording.
set -e
dir=$1
rm -rf "$dir" && mkdir -p "$dir/shop" "$dir/tests" && cd "$dir"
git init -q -b main
git config user.email demo@example.invalid && git config user.name demo
: > shop/__init__.py
cat > shop/money.py <<'PY'
from decimal import ROUND_HALF_UP, Decimal


def to_cents(amount: Decimal) -> int:
    """Round an amount to whole cents, halves up."""
    return int((amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
PY
cat > shop/cart.py <<'PY'
from dataclasses import dataclass, field
from decimal import Decimal

from shop.money import to_cents


@dataclass
class Item:
    name: str
    price: Decimal
    qty: int = 1


@dataclass
class Cart:
    items: list[Item] = field(default_factory=list)

    def add(self, item: Item) -> None:
        self.items.append(item)

    def subtotal(self) -> Decimal:
        total = Decimal(0)
        for i in self.items:
            total += i.price * i.qty
        return total

    def total_cents(self) -> int:
        amount = self.subtotal()
        return to_cents(amount)
PY
cat > tests/test_cart.py <<'PY'
from decimal import Decimal

from shop.cart import Cart, Item


def test_total():
    cart = Cart()
    cart.add(Item("tea", Decimal("3.50"), qty=2))
    assert cart.total_cents() == 700
PY
git add -A && git commit -qm "Cart with items and a total"
git checkout -qb coupons
cat > shop/coupons.py <<'PY'
from dataclasses import dataclass
from decimal import Decimal


@dataclass(frozen=True)
class Coupon:
    code: str
    percent_off: int


def apply_coupon(amount: Decimal, coupon: Coupon | None) -> Decimal:
    """Take the coupon's percentage off the amount."""
    if coupon is None:
        return amount
    if not 0 < coupon.percent_off <= 100:
        raise ValueError(f"bad coupon {coupon.code}")
    return amount * (100 - coupon.percent_off) / 100
PY
git add -A && git commit -qm "Coupons: a percentage off"
cat > shop/cart.py <<'PY'
from dataclasses import dataclass, field
from decimal import Decimal

from shop.coupons import Coupon, apply_coupon
from shop.money import to_cents


@dataclass
class Item:
    name: str
    price: Decimal
    qty: int = 1


@dataclass
class Cart:
    items: list[Item] = field(default_factory=list)
    coupon: Coupon | None = None

    def add(self, item: Item) -> None:
        self.items.append(item)

    def remove(self, name: str) -> None:
        for item in list(self.items):
            if item.name == name:
                self.items.remove(item)

    def subtotal(self) -> Decimal:
        total = Decimal(0)
        for i in self.items:
            total += i.price * i.qty
        return total

    def total_cents(self) -> int:
        amount = self.subtotal()
        amount = apply_coupon(amount, self.coupon)
        return to_cents(amount)
PY
cat >> tests/test_cart.py <<'PY'


def test_coupon():
    cart = Cart(coupon=Coupon("TEN", 10))
    cart.add(Item("tea", Decimal("3.50"), qty=2))
    assert cart.total_cents() == 630
PY
sed -i 's/^from shop.cart import Cart, Item$/from shop.cart import Cart, Item\nfrom shop.coupons import Coupon/' tests/test_cart.py
git commit -qam "Cart takes a coupon; remove an item"
