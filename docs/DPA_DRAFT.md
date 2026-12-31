# Data Processing Agreement (draft)

> **Draft, not in force.** A lawyer must review this before it is offered to any customer. Points marked **[confirm]** are facts or choices only Mettle Technologies can settle.

This agreement is between **Mettle Technologies LLC**, 971 US Highway 202N, Ste N, Branchburg, NJ 08876, United States ("SnipForce") and the business that uses the SnipForce service (the "Salon"). It forms part of the terms of service. If the two conflict on personal data, this agreement applies.

## 1. Roles

The Salon decides why and how its clients' and team's personal data is used. It is the controller. SnipForce handles that data only to provide the service, and is the processor. For its own account and billing records, SnipForce is a controller, and its privacy policy applies instead.

## 2. What is processed

| | |
|---|---|
| **Purpose** | Running the Salon's bookings, sales, client records, staff records, payroll, forms and messages |
| **People** | The Salon's clients, team members, suppliers and anyone who books or joins a queue |
| **Data** | Names, phone numbers, email addresses, birthdays, notes, visit and purchase history, reviews, staff attendance and pay, signatures |
| **Special category data** | Health information, only where the Salon uses consultation or consent forms or writes it in notes |
| **Duration** | While the Salon's account is open, then until deletion under section 9 |

## 3. SnipForce's duties

SnipForce will:

1. process the data only on the Salon's documented instructions, which are this agreement, the terms and what the Salon does in the service;
2. tell the Salon if it believes an instruction breaks data protection law;
3. make sure anyone with access is bound by confidentiality;
4. apply the security measures in Annex A;
5. not sell the data or use it for its own marketing.

## 4. The Salon's duties

The Salon will have a lawful basis for the data it collects, give people the information the law requires, and have the right permission for health information and marketing messages. It decides which team members can see what, and removes access when someone leaves.

## 5. Other companies SnipForce uses

The Salon gives general permission to use the companies in Annex B. SnipForce will give at least **[confirm: 30]** days' notice by email before adding or replacing one. The Salon may object on reasonable data protection grounds. If no solution is found, it may close its account without penalty. SnipForce binds each company to equivalent duties and remains responsible for their work.

## 6. Transfers abroad

SnipForce is based in the United States and data may be stored or accessed outside the Salon's country. Where the law requires it, the parties rely on:

- the European Commission's Standard Contractual Clauses (Decision 2021/914), Module Two, for the EEA **[confirm: annexes, governing law and supervisory authority]**;
- the UK International Data Transfer Addendum, for the United Kingdom **[confirm]**;
- the transfer rules of any other country the Salon trades in, such as the UAE and Saudi Arabia **[confirm with local counsel]**.

## 7. People's rights

If someone asks SnipForce to see, correct, delete or move their data, SnipForce passes the request to the Salon without undue delay and helps the Salon answer it.

## 8. Data breaches

SnipForce will tell the Salon without undue delay, and within **[confirm: 48]** hours of becoming aware of a breach affecting its data. It will say what happened, which data and roughly how many people are affected, the likely consequences and what is being done, adding details as they become known. The Salon decides whether to notify authorities or the people affected.

## 9. Deletion and return

The Salon can export its data at any time. After the account closes, SnipForce deletes the data within **[confirm: 90]** days, and from backups within **[confirm: a further 30]** days, unless the law requires it to be kept.

## 10. Checks

On request, SnipForce gives the Salon the information it needs to show that this agreement is being followed. If that isn't enough, the Salon may arrange an audit once a year with 30 days' notice, at its own cost and without access to other customers' data. SnipForce also helps with data protection impact assessments where the law requires them.

## 11. Liability, term and law

Liability follows the terms of service, except where the law doesn't allow it to be limited. This agreement lasts as long as SnipForce holds the data. Governing law: **[confirm]**.

---

## Annex A: security measures

- Each business's data is kept separate by rules in the database itself.
- Access within a business is limited by role, by permission and by location.
- Connections are encrypted. Encryption of stored data is provided by the database host **[confirm with Supabase plan]**.
- Passwords are never stored in readable form.
- Signed forms can't be altered. Only the business owner can erase one.
- Sensitive actions, such as refunds and permission changes, are recorded in an audit log.
- Backups: **[confirm: how often, how long kept, and that a restore has been tested]**.
- Access by SnipForce staff: **[confirm: who has it, and that two-step sign-in is on]**.

## Annex B: companies used

| Company | What for | Data | Where |
|---|---|---|---|
| Supabase | Database, sign-in, file storage | All business data | **[confirm project region]** |
| Vercel | Hosting | Data passing through the website | **[confirm region]** |
| Resend | Email | Names, email addresses, message content | **[confirm]** |
| Twilio | SMS and WhatsApp reminders, only if used | Phone numbers, first names, appointment times | **[confirm]** |
| Stripe | Deposits and online payments, only if used | Names, email addresses, card payments. Card numbers go to Stripe only | **[confirm; Stripe also acts as a controller for some of this]** |
| Phone notification services of Apple, Google, Mozilla and Microsoft | Client app notifications, only for clients who switch them on | An encrypted notification and the device's address | **[confirm]** |
| Anthropic | Written summary of business insights, only when asked for | Business figures, not client records | **[confirm]** |

Contact: hello@snip-force.com. Data protection officer or EU/UK representative: **[confirm whether one is required]**.
