"""A positive count is a reason to investigate, not a failure diagnosis."""


def sector_warning(pending, offline_uncorrectable):
    if pending is None and offline_uncorrectable is None:
        return None
    return any(value is not None and value > 0 for value in (pending, offline_uncorrectable))
