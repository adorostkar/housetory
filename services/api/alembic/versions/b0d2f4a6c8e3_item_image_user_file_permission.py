"""allow user-file item image provenance

Revision ID: b0d2f4a6c8e3
Revises: a9c1e3f5b7d2
Create Date: 2026-11-29 17:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b0d2f4a6c8e3"
down_revision: str | None = "a9c1e3f5b7d2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        "permission_basis IS NULL OR permission_basis in "
        "('public_web', 'configured_source_policy', 'provider_license', 'user_link', "
        "'user_file')",
    )


def downgrade() -> None:
    user_file = op.get_bind().scalar(
        sa.text("select count(*) from item_images where permission_basis = 'user_file'")
    )
    if user_file:
        raise RuntimeError("Cannot downgrade while user-file reference-image rows exist.")
    op.drop_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_item_images_valid_permission_basis"),
        "item_images",
        "permission_basis IS NULL OR permission_basis in "
        "('public_web', 'configured_source_policy', 'provider_license', 'user_link')",
    )
