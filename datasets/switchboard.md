# Switchboard operations guide

## Overflow handling

Switchboard routes events to the fallback queue when all primary workers are busy. The fallback queue capacity is 240 messages. When the fallback queue is full, Switchboard rejects new events with HTTP 429 and a Retry-After header of 15 seconds.

## Recovery

Operators can pause dispatch for maintenance using the pause command in the control console. Intake continues while dispatch is paused. The dispatcher restores normal routing when the operator issues the resume command.

## Retention

Completed delivery records remain in the audit log for 21 days. The system records event identifiers and status transitions. Payloads are excluded from audit records.
