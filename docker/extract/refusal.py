"""A refusal the extractor reports to the platform, as the reason in its result (spec 12.5)."""


class Refused(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason
