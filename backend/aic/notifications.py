"""Email content for application events."""
import re

from . import db
from .mailer import render_email

PROGRAM_NAMES = {
    "preincubation": "Pre-Incubation Program",
    "incubation": "Incubation Program",
    "internship": "Internship Program",
}


def _applicant(program, record):
    if program == "preincubation":
        return record.get("founder_name") or record.get("name"), record.get("startup_name")
    if program == "incubation":
        return record.get("founder_name"), record.get("startup_name")
    return record.get("name"), None


def application_received(mailer, program, record):
    name, startup = _applicant(program, record)
    ref = db.reference(program, record["id"])
    details = [("Reference", ref), ("Program", PROGRAM_NAMES[program])]
    if startup:
        details.append(("Startup", startup))
    mailer.send(
        record["email"],
        f"We've received your application ({ref})",
        render_email(
            "Application received",
            [
                f"Hello {name or 'there'},",
                f"Thank you for applying to the AIC MUJ {PROGRAM_NAMES[program]}. "
                "Our team will review your application and contact you by email about next steps.",
            ],
            details,
        ),
    )


def admin_new_application(mailer, admin_email, program, record):
    if not admin_email:
        return
    name, startup = _applicant(program, record)
    ref = db.reference(program, record["id"])
    details = [("Reference", ref), ("Applicant", name), ("Email", record.get("email"))]
    if startup:
        details.append(("Startup", startup))
    if record.get("sector"):
        details.append(("Sector", record["sector"]))
    if record.get("preferred_role"):
        details.append(("Preferred role", record["preferred_role"]))
    mailer.send(
        admin_email,
        f"New {PROGRAM_NAMES[program]} application: {startup or name} ({ref})",
        render_email(
            f"New {PROGRAM_NAMES[program]} application",
            ["A new application was submitted through the AIC MUJ portal. Sign in to the staff workspace to review it."],
            details,
            closing="",
        ),
    )


STATUS_MESSAGES = {
    ("preincubation", "Approved"): (
        "You've been accepted into Pre-Incubation",
        "Congratulations! Your application has been accepted into the AIC MUJ Pre-Incubation Program. "
        "Our team will be in touch with onboarding details.",
    ),
    ("preincubation", "Rejected"): (
        "Update on your application",
        "Thank you for your interest in the AIC MUJ Pre-Incubation Program. After careful review, we are unable "
        "to offer you a place at this time. We encourage you to keep building and to apply again in future.",
    ),
    ("preincubation", "Graduated"): (
        "Congratulations on graduating",
        "Congratulations on graduating from the AIC MUJ Pre-Incubation Program. We look forward to your next steps.",
    ),
    ("incubation", "Approved"): (
        "You've been accepted into Incubation",
        "Congratulations! Your startup has been accepted into the AIC MUJ Incubation Program. "
        "Our team will be in touch with onboarding details.",
    ),
    ("incubation", "Rejected"): (
        "Update on your application",
        "Thank you for applying to the AIC MUJ Incubation Program. After careful review, we are unable to offer "
        "incubation at this time. We encourage you to apply again as your startup progresses.",
    ),
    ("internship", "Selected"): (
        "You've been selected for an internship",
        "Congratulations! You've been selected for an internship with AIC MUJ. Our team will contact you with details.",
    ),
    ("internship", "Rejected"): (
        "Update on your internship application",
        "Thank you for applying for an internship with AIC MUJ. We are unable to offer you a role at this time, "
        "but we encourage you to apply again for future openings.",
    ),
}


def status_changed(mailer, program, record, status):
    message = STATUS_MESSAGES.get((program, status))
    if not message:
        return False
    heading, text = message
    name, startup = _applicant(program, record)
    ref = db.reference(program, record["id"])
    details = [("Reference", ref)] + ([("Startup", startup)] if startup else [])
    mailer.send(
        record["email"],
        f"{heading} ({ref})",
        render_email(heading, [f"Hello {name or 'there'},", text], details),
    )
    return True


def pitch_scheduled(mailer, record):
    name, startup = _applicant("preincubation", record)
    details = [
        ("Startup", startup),
        ("Date", record.get("pitch_date")),
        ("Time", record.get("pitch_time")),
        ("Meeting link", record.get("pitch_link")),
    ]
    mailer.send(
        record["email"],
        f"Your pitch is scheduled ({db.reference('preincubation', record['id'])})",
        render_email(
            "Your evaluation pitch is scheduled",
            [f"Hello {name or 'there'},", "You've been invited to pitch your startup to the AIC MUJ evaluation panel."],
            details,
        ),
    )


def document_shared(mailer, owner_type, record, title, attachment):
    """Send an AIC-issued document (offer letter, certificate, …) to the applicant/startup."""
    if owner_type == "startup":
        name, startup = record.get("founder"), record.get("startup_name")
        details = [("Startup", startup)]
    else:
        name, startup = _applicant(owner_type, record)
        details = [("Reference", db.reference(owner_type, record["id"]))] + ([("Startup", startup)] if startup else [])
    details.append(("Document", title))
    mailer.send(
        record["email"],
        f"{title} from AIC MUJ",
        render_email(
            title,
            [
                f"Hello {name or 'there'},",
                f"AIC MUJ Incubation Foundation has shared a document with you: {title}. It is attached to this email.",
            ],
            details,
        ),
        attachments=[attachment],
    )


def review_requested(mailer, to, founder, startup, period_label, link, reminder=False):
    """Ask a startup for its monthly update (or remind it). ``link`` opens the form; no login needed."""
    heading = f"Reminder: your {period_label} update" if reminder else f"Your monthly update for {period_label}"
    opening = (
        f"This is a reminder that we haven't yet received {startup}'s update for {period_label}."
        if reminder
        else f"It's time for {startup}'s monthly review. Please tell us how {period_label} went."
    )
    mailer.send(
        to,
        f"{heading}: {startup}",
        render_email(
            heading,
            [
                f"Hello {founder or 'there'},",
                opening,
                "The form takes about ten minutes: your key numbers, highlights, challenges, goals for next month "
                "and anything you need from AIC. You can come back to the same link to make changes until we "
                "have reviewed it.",
            ],
            [("Startup", startup), ("Month", period_label)],
            action=("Share your update", link),
        ),
    )


def admin_review_submitted(mailer, admin_email, startup, period_label, help_areas, resubmitted=False):
    if not admin_email:
        return
    details = [("Startup", startup), ("Month", period_label)]
    if help_areas:
        details.append(("Help asked for", help_areas))
    mailer.send(
        admin_email,
        f"{'Updated' if resubmitted else 'New'} monthly update: {startup} ({period_label})",
        render_email(
            "Monthly update received",
            [
                f"{startup} has {'changed' if resubmitted else 'sent'} its update for {period_label}. "
                "Sign in to the staff workspace to review it."
            ],
            details,
            closing="",
        ),
    )


def announcement(founder, startup, subject, message, details=(), link=None):
    """An announcement (event invite, notice) for one startup. Returns (subject, html).

    ``message`` is the text staff wrote; blank lines separate paragraphs.
    ``link`` is an optional (label, url) button.
    """
    text = message.replace("\r\n", "\n")
    paragraphs = [part.strip() for part in re.split(r"\n\s*\n", text) if part.strip()]
    greeting = f"Hello {founder or (startup and f'{startup} team') or 'there'},"
    return subject, render_email(subject, [greeting, *paragraphs], list(details) or None, action=link)
