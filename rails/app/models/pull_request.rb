# A merged PR, as the stats cron recorded it. Joined on
# `merge_commit_sha`, which leads the comparison tables' unique index.
class PullRequest < Stats
  self.primary_key = [ "number", "repository" ]
end
