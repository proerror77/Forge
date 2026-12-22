-- Upgrade and rollback use this in the publication transaction, before its
-- first snapshot. Fail closed on a live writer or claim. Hold the lock until
-- commit/abort. Never run it as an independent "check OK" before a later switch.
LOCK TABLE eigos_personal_v100.action_effects IN EXCLUSIVE MODE NOWAIT;
DO $effect_gate$
BEGIN
  -- Include delayed retries, live and expired leases, regardless of handler,
  -- remaining attempts, business record status or receipt file availability.
  IF EXISTS (SELECT FROM eigos_personal_v100.action_effects
             WHERE ontology = 'PersonalLife' AND state IN ('pending', 'working')) THEN
    RAISE EXCEPTION 'PersonalLife external effects must drain before upgrade or rollback'
      USING ERRCODE = '55000';
  END IF;
END
$effect_gate$;
