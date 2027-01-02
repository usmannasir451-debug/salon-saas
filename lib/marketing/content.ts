/**
 * Website copy. Every capability described here exists in the product today.
 * When a feature ships, add it here — never describe roadmap items as available.
 */
export type FeatureSection = { title: string; body: string; points: string[] }
export type FeaturePage = {
  slug: string
  nav: string
  navBlurb: string
  group: 'Front desk' | 'Clients' | 'Team & business'
  eyebrow: string
  title: string
  intro: string
  preview: 'calendar' | 'pos' | 'appointments' | 'clients' | 'staff' | 'reports' | 'locations' | 'memberships' | 'payments' | 'booking' | 'queue' | 'tv' | 'inventory'
  sections: FeatureSection[]
  related: string[]
}

export const FEATURES: FeaturePage[] = [
  {
    slug: 'calendar',
    nav: 'Calendar & scheduling',
    navBlurb: 'Drag-and-drop day, week and month views',
    group: 'Front desk',
    eyebrow: 'Calendar & scheduling',
    title: 'See the whole day at a glance — and change it with a drag',
    intro: 'A calm, readable calendar that shows who is booked, with whom, and for how long. Drag a booking to move it, stretch it to change its length, and block out time off — online booking respects all of it.',
    preview: 'calendar',
    sections: [
      { title: 'One column per team member', body: 'The day view puts every team member side by side with their working hours shaded, so you can see at a glance who is free. Week and month views give you the bigger picture.', points: ['Day, week and month views', 'Filter by location and team member', 'Appointment length drawn to scale, with a live “now” line'] },
      { title: 'Drag, drop, done', body: 'Move a booking to another time, day or team member by dragging it, or drag its bottom edge to make it longer. If it clashes with another booking or someone’s time off, SnipForce asks before saving — and you can undo straight away.', points: ['Click an empty slot to book it', 'Double-bookings outlined in red', 'Confirm, check in and bill, no-show or cancel from one click'] },
      { title: 'Working hours and time off', body: 'Set each team member’s weekly schedule and block out lunch breaks, training, holidays or a day off. Blocked time shows on the calendar and is never offered on your online booking page.', points: ['Per-person weekly schedules', 'Block time for one person or the whole business', 'Per-location blocks for multi-site teams'] },
    ],
    related: ['appointments', 'walk-ins', 'staff'],
  },
  {
    slug: 'appointments',
    nav: 'Appointments',
    navBlurb: 'Book, confirm, check in and bill',
    group: 'Front desk',
    eyebrow: 'Appointment management',
    title: 'From booking to checkout in one continuous flow',
    intro: 'Book a client in a few keystrokes. Type a phone number and SnipForce pulls up their name, visit history, loyalty points and active membership before you’ve finished the booking.',
    preview: 'appointments',
    sections: [
      { title: 'Recognise every returning client', body: 'Phone lookup runs as you type. Use the saved name with one click and see visits, points and memberships right under the field — no switching screens.', points: ['Instant client lookup by phone', 'Visit count, loyalty balance and membership shown inline', 'Required details enforced so records stay clean'] },
      { title: 'Check in and bill in one click', body: 'When the client arrives, “Check in / Bill” opens the point of sale with the client, staff member, location and services already filled in. When payment is complete, the appointment is marked completed automatically.', points: ['No re-typing at the desk', 'Appointment and sale stay linked', 'Receipts generated as PDF'] },
      { title: 'Fewer no-shows', body: 'Clients get an automatic email reminder before their appointment — 2 hours to 2 days ahead, you choose — sent from your salon’s name. Confirming a requested booking emails the client too.', points: ['Automatic email reminders', 'Confirmation emails', 'Five clear statuses, from pending to completed'] },
    ],
    related: ['calendar', 'pos', 'clients'],
  },
  {
    slug: 'walk-in-queue',
    nav: 'Walk-in queue & check-in',
    navBlurb: 'Self check-in, live waits, TV calling',
    group: 'Front desk',
    eyebrow: 'Walk-in queue & self check-in',
    title: 'A calm waiting area, even on your busiest night',
    intro: 'Customers check themselves in, see a live waiting time on their own phone and get called by number on your TV. Your team runs the queue from the front desk — or from their own phone at the chair.',
    preview: 'queue',
    sections: [
      { title: 'Check in from a tablet or a link', body: 'Put a tablet at reception or a QR poster on the door. Customers choose their services and who they’d like — with live waiting times for each person — and join in seconds. You can also allow joining before they arrive.', points: ['Kiosk mode that resets itself', 'Printable A4, A5 and counter QR posters', 'One place per phone number'] },
      { title: 'Their place, live, on their phone', body: 'Every customer gets a private tracking link with their number, how many are ahead, the estimated wait and who will serve them. No app, no paid messages — they share it to WhatsApp or anywhere themselves.', points: ['Updates every few seconds', '“Almost your turn” and “It’s your turn”', 'Leave the queue from the link'] },
      { title: 'Called by number on your TV', body: 'Open a secret link on any TV: it shows who’s being called and where to go (“Chair 2 · Jordan”), who’s next and a QR code to join. First name and initial only — never phone numbers.', points: ['Chime when someone is called', 'Chair and team member on screen', 'Works on any TV with a browser'] },
      { title: 'Fair, and it never double-books', body: 'Walk-ins and online bookings share the same planner, so nobody is promised the same chair time. Booked appointments keep their time, someone who misses their turn moves back a few places, and payment always happens at checkout.', points: ['Waits based on real appointments and hours', 'Missed-turn rules you set', 'Revenue only from checkout'] },
    ],
    related: ['walk-ins', 'online-booking', 'staff'],
  },
  {
    slug: 'walk-ins',
    nav: 'Walk-ins',
    navBlurb: 'Serve clients who don’t book ahead',
    group: 'Front desk',
    eyebrow: 'Walk-ins',
    title: 'No booking? No problem.',
    intro: 'Walk-in clients go straight to checkout. Pick the services, assign the staff member, and take payment — the visit is added to the client’s history and your reports.',
    preview: 'pos',
    sections: [
      { title: 'Always one tap away', body: 'A quick-access walk-in button is available from every screen, so the front desk never has to hunt for it during a rush.', points: ['Floating walk-in shortcut', 'Works on desktop, tablet and phone'] },
      { title: 'Every walk-in is a client record', body: 'Enter a phone number and the walk-in is linked to the client’s profile, earning loyalty points and counting towards their visit history.', points: ['Automatic client history', 'Loyalty earned on every visit', 'Staff member required, so commissions are right'] },
      { title: 'A daily orders log', body: 'Step back through previous days to review or reprint any sale.', points: ['Day-by-day order history', 'Receipts on demand'] },
      { title: 'Busy evenings? Run a live queue', body: 'When walk-ins stack up, let them check in on a tablet or from a link, follow their place on their own phone, and get called by number on your TV.', points: ['Self check-in and live waiting times', 'Tracking link customers share themselves', 'Numbers called on a TV screen'] },
    ],
    related: ['pos', 'appointments', 'clients'],
  },
  {
    slug: 'pos',
    nav: 'Point of sale',
    navBlurb: 'Fast checkout for services and deals',
    group: 'Front desk',
    eyebrow: 'Point of sale',
    title: 'Checkout that keeps up with a busy reception desk',
    intro: 'A split-screen register: services and deals on the left, the order on the right. Add items with a tap, adjust quantities, apply a discount or loyalty points, and take payment.',
    preview: 'pos',
    sections: [
      { title: 'Designed around speed', body: 'Search or tap services, add several at once with quantities, and see the total update instantly. Discounts and loyalty stay tucked away until you need them.', points: ['Service and deal grid with search', 'Quantities per item', 'Discounts by amount or percentage'] },
      { title: 'Memberships and packages, applied automatically', body: 'When a client has an active membership or package, SnipForce shows it at checkout. Redeem included services in one click, or pay from a prepaid balance.', points: ['Membership and package redemption', 'Balance-based memberships', 'Remaining sessions tracked for you'] },
      { title: 'Take payment your way', body: 'Record cash, card terminal, bank transfer, wallets or any method you configure. Every sale is broken down by method for end-of-day reconciliation.', points: ['Configurable payment methods', 'Tax on receipts', 'Branded PDF receipts'] },
    ],
    related: ['walk-ins', 'payments', 'memberships'],
  },
  {
    slug: 'payments',
    nav: 'Payments',
    navBlurb: 'Every method, reconciled',
    group: 'Front desk',
    eyebrow: 'Payments',
    title: 'Know exactly how every sale was paid',
    intro: 'SnipForce records payments against every appointment and walk-in using the methods your business accepts — and works alongside the card terminal you already use.',
    preview: 'payments',
    sections: [
      { title: 'Your methods, your names', body: 'Turn payment methods on or off and rename them to match how your team talks — cash, card, bank transfer, local wallets.', points: ['Configurable list of methods', 'Payment method required at checkout'] },
      { title: 'Reconcile in minutes', body: 'The dashboard breaks revenue down by payment method for any period, so closing the till takes minutes, not an hour.', points: ['Revenue by payment method', 'Discounts and loyalty shown separately', 'Net revenue after discounts'] },
      { title: 'Taxes and currencies for your region', body: 'Set your currency, time zone and tax rate once. Prices and receipts follow your local format.', points: ['Any currency', 'Tax rate per business', 'Local date and time formats'] },
    ],
    related: ['pos', 'reporting', 'multi-location'],
  },
  {
    slug: 'online-booking',
    nav: 'Online booking',
    navBlurb: 'Clients book themselves, 24/7',
    group: 'Clients',
    eyebrow: 'Online booking',
    title: 'Let clients book while you sleep',
    intro: 'Every SnipForce business gets its own booking page. Share the link on Instagram, Google and WhatsApp — clients pick a service, a team member and a time that is genuinely free, and the appointment lands straight in your calendar.',
    preview: 'booking',
    sections: [
      { title: 'Only real availability', body: 'Times come from your opening hours and your team’s actual calendar, so clients can never book a slot that is already taken — even if two people try at the same moment.', points: ['Opening hours per location', 'Minimum notice and how far ahead clients can book', 'Slot length you choose'] },
      { title: 'Your brand, your rules', body: 'The page shows your logo and name. Confirm bookings automatically or approve each one, choose which services and team members appear, and add a message such as your cancellation policy.', points: ['Auto-confirm or approve', 'Choose bookable services and staff', '“Anyone available” spreads bookings fairly'] },
      { title: 'Several services, the right people', body: 'Clients can book a colour with one stylist and a blow-dry with another in a single visit. SnipForce only offers the team members who actually do each service, and plans the times back to back.', points: ['Different team member per service', 'Only people who do the service are offered', 'Times planned back to back'] },
      { title: 'Nothing to re-type', body: 'Online bookings appear in Appointments and the calendar with an “Booked online” tag, new clients are added to your client list, and both you and the client get an email confirmation.', points: ['Instant notification', 'Email confirmations and reminders', 'Add-to-calendar for clients'] },
    ],
    related: ['calendar', 'appointments', 'clients'],
  },
  {
    slug: 'clients',
    nav: 'Client management',
    navBlurb: 'Profiles, history and loyalty',
    group: 'Clients',
    eyebrow: 'Client management',
    title: 'Every client, every visit, in one place',
    intro: 'Client profiles build themselves from appointments and walk-ins. See full visit history, spend, loyalty balance and active memberships — and know who you’re speaking to before they say their name.',
    preview: 'clients',
    sections: [
      { title: 'Profiles that build themselves', body: 'Phone number is the key, so every booking and sale lands on the right profile without manual data entry.', points: ['Full visit history', 'Loyalty points earned and redeemed', 'Active memberships and packages'] },
      { title: 'A loyalty programme with no extra software', body: 'Choose what percentage of each bill becomes points and how long points last. Clients redeem them at checkout.', points: ['Configurable earn rate', 'Optional points expiry', 'Full transaction log'] },
      { title: 'Consultation and consent forms', body: 'Clients answer your questions and sign on their own phone before the visit, or on your tablet when they arrive. Answers that need care are flagged on the booking, and a signed form can’t be changed afterwards.', points: ['Ask once, every visit or every few months', 'Linked to the services that need them', 'Only people you allow can read the answers'] },
      { title: 'Emails that bring clients back', body: 'Send birthday and “we miss you” emails automatically, or write to a group such as regulars or clients who haven’t been in for 60 days. Only clients who agreed are emailed, unless you choose otherwise.', points: ['Birthday and win-back emails', 'Unsubscribe link in every email', 'See how many came back afterwards'] },
      { title: 'Your data, exportable', body: 'Export clients, appointments, expenses and payroll to CSV whenever you need to.', points: ['CSV export for your records', 'Profit & loss as PDF'] },
    ],
    related: ['memberships', 'appointments', 'reporting'],
  },
  {
    slug: 'memberships',
    nav: 'Memberships & packages',
    navBlurb: 'Recurring revenue made simple',
    group: 'Clients',
    eyebrow: 'Memberships & packages',
    title: 'Turn regulars into recurring revenue',
    intro: 'Create membership plans that include a set number of services each period, or a prepaid balance — plus one-off packages of sessions with an expiry date.',
    preview: 'memberships',
    sections: [
      { title: 'Two kinds of membership', body: 'Service-based plans include specific services per period. Balance-based plans give the client a credit to spend. Both can include a discount on everything else.', points: ['Monthly, quarterly or yearly', 'Included services with quantities', 'Member discount on other services'] },
      { title: 'Packages with expiry', body: 'Sell bundles like “5 blow-dries” with a validity period. Sessions are deducted automatically at checkout.', points: ['Sessions remaining tracked', 'Expiry dates enforced', 'Expiring-soon alerts on the dashboard'] },
      { title: 'See what it’s worth', body: 'Active members, membership revenue and packages sold appear on your dashboard and in your profit & loss report.', points: ['Members count and revenue', 'Membership revenue in P&L'] },
    ],
    related: ['clients', 'pos', 'reporting'],
  },
  {
    slug: 'staff',
    nav: 'Staff management',
    navBlurb: 'Schedules, pay, permissions',
    group: 'Team & business',
    eyebrow: 'Staff management',
    title: 'Run your team without spreadsheets',
    intro: 'Keep staff records, track attendance, calculate pay with commission, and give each person a login that shows exactly what their role needs — nothing more.',
    preview: 'staff',
    sections: [
      { title: 'Roles and permissions that make sense', body: 'Owner, regional manager, manager, receptionist, cashier and staff roles, with per-person permission overrides and optional restriction to a single location.', points: ['Six built-in roles', 'Custom permissions per person', 'Location-restricted access'] },
      { title: 'Pay that calculates itself', body: 'Fixed salary, commission or both. Payroll pulls each person’s revenue, applies pro-rata and attendance adjustments, and records when you paid.', points: ['Fixed, commission or both', 'Attendance-based deductions', 'Payment records per month'] },
      { title: 'The right person for every service', body: 'Choose which services each team member does. Booking, checkout and the walk-in queue only offer people who can do the job.', points: ['Services per team member', 'Used by booking, checkout and the queue', 'Working hours and time off'] },
      { title: 'Their queue on their phone', body: 'Stylists open My queue on their own phone: who they’re serving, who’s next, and one big button to call, start and finish. They only see their own customers and their own location.', points: ['Call, start and finish from the chair', 'Choose their chair for the day', 'Their bookings for today'] },
      { title: 'Performance you can see', body: 'Revenue, appointments and walk-ins per team member, so you can recognise your top performers and spot who needs support.', points: ['Revenue per staff member', 'Attendance summary', 'Leave allowance tracking'] },
    ],
    related: ['multi-location', 'reporting', 'calendar'],
  },
  {
    slug: 'multi-location',
    nav: 'Locations & business',
    navBlurb: 'One business, many branches',
    group: 'Team & business',
    eyebrow: 'Business & location management',
    title: 'One login to run every location',
    intro: 'Add locations as you grow. Appointments, sales, attendance and expenses are recorded per location, and owners see the whole picture or drill into a single branch.',
    preview: 'locations',
    sections: [
      { title: 'Central control, local focus', body: 'Owners and regional managers see every location; branch managers and front-desk staff can be restricted to their own.', points: ['Location filters across the product', 'Branch-restricted team logins', 'Regional manager role'] },
      { title: 'Access that follows the location', body: 'Give a user one location or several. They only see those locations — in every list, report and screen — and the system refuses anything outside them, even if someone edits a request by hand.', points: ['One or many locations per user', 'Enforced on the server, not just hidden', 'Each location with its own hours, queue and TV'] },
      { title: 'Branded as your business', body: 'Upload your logo and it appears in the app, on your booking page, receipts and client emails.', points: ['Your logo and name', 'Light and dark mode'] },
      { title: 'Configured for your region', body: 'Currency, time zone, tax rate and date formats are settings, not code. SnipForce works the same in Dubai, London or Lahore.', points: ['Any currency and time zone', 'Local tax label and rate'] },
    ],
    related: ['staff', 'reporting', 'walk-in-queue'],
  },
  {
    slug: 'reporting',
    nav: 'Reporting & analytics',
    navBlurb: 'Know your numbers',
    group: 'Team & business',
    eyebrow: 'Reporting & analytics',
    title: 'Answers, not spreadsheets',
    intro: 'A dashboard that compares every number with the previous period, plus a profit & loss report that brings revenue, discounts, loyalty and expenses together.',
    preview: 'reports',
    sections: [
      { title: 'Walk-in queue reports', body: 'See how many walk-ins you served, how long people waited, how many left or didn’t come when called, your busiest hours and who served whom. Money comes only from completed checkouts.', points: ['Average wait and service time', 'Busiest hours and days', 'Sales from walk-ins (owners only)'] },
      { title: 'A dashboard that explains itself', body: 'Revenue, appointments, walk-ins and discounts for today, this week, this month or any range — each with the change versus the previous period.', points: ['Period comparisons', 'Sales by source and payment method', 'Busy-hours heatmap'] },
      { title: 'Profit & loss, built in', body: 'Gross revenue from appointments, walk-ins and memberships, less discounts and loyalty, less expenses — by month and location, exportable to PDF.', points: ['P&L by month and location', 'Expense categories and budgets', 'PDF export'] },
      { title: 'Stock and spend under control', body: 'Track inventory with reorder alerts, purchase orders and deliveries, and log expenses with receipt photos.', points: ['Low-stock alerts', 'Purchase orders and deliveries', 'Receipt uploads and recurring expenses'] },
    ],
    related: ['walk-in-queue', 'inventory', 'multi-location'],
  },
  {
    slug: 'inventory',
    nav: 'Inventory & purchasing',
    navBlurb: 'Stock, purchase orders, deliveries',
    group: 'Team & business',
    eyebrow: 'Inventory & purchasing',
    title: 'Know what’s on the shelf — and what’s on the way',
    intro: 'Track retail and salon-use stock per location, reorder before you run out, and record deliveries against purchase orders so costs and quantities are always right.',
    preview: 'inventory',
    sections: [
      { title: 'Stock that updates itself', body: 'Products sold at checkout and products your services use up are taken out of stock automatically, at the right location. Low-stock alerts tell you what to reorder.', points: ['Stock per location', 'Retail and salon-use products', 'Low-stock alerts'] },
      { title: 'Purchase orders in a few clicks', body: 'Add low-stock items to a purchase order in one click, send it to your supplier by email or as a WhatsApp link, and print or share it as a clean document.', points: ['“Add low stock” to an order', 'Email and WhatsApp sharing', 'Printable documents'] },
      { title: 'Deliveries that match the order', body: 'Record what actually arrived — the full order, part of it, or more — with today’s prices. Each delivery gets its own goods received note and updates stock and costs.', points: ['Partial and over-deliveries', 'Changed prices recorded', 'Goods received notes (GRN)'] },
    ],
    related: ['reporting', 'pos', 'multi-location'],
  },
]

export type Industry = { slug: string; name: string; short: string; title: string; intro: string; points: { title: string; body: string }[]; features: string[] }

export const INDUSTRIES: Industry[] = [
  { slug: 'hair-salons', name: 'Hair salons', short: 'Cuts, colour and chair time', title: 'Salon software that keeps every chair moving', intro: 'Long colour appointments, quick trims and walk-ins all on one calendar — with commission and product tracking built in.', points: [
    { title: 'Long and short services side by side', body: 'Durations are drawn to scale, so a three-hour colour and a 30-minute cut are easy to read at a glance.' },
    { title: 'Commission without the calculator', body: 'Revenue per stylist feeds straight into payroll.' },
    { title: 'Regulars rewarded', body: 'Loyalty points and memberships keep clients coming back.' },
  ], features: ['calendar', 'pos', 'staff'] },
  { slug: 'barbershops', name: 'Barbershops', short: 'Walk-ins and quick turnarounds', title: 'Built for the walk-in rush', intro: 'Most barbershop clients don’t book. SnipForce gets them from the door to the chair to checkout with as few taps as possible.', points: [
    { title: 'Walk-in first', body: 'A walk-in button on every screen and a checkout designed for speed.' },
    { title: 'Who cut whom', body: 'Every sale is assigned to a barber, so pay and performance are always accurate.' },
    { title: 'Simple memberships', body: 'Offer monthly cut plans and track remaining visits automatically.' },
  ], features: ['walk-ins', 'pos', 'memberships'] },
  { slug: 'spas', name: 'Spas', short: 'Treatments, packages, memberships', title: 'Calm operations for calm spaces', intro: 'Packages, memberships and treatment menus — managed with the same calm your clients expect.', points: [
    { title: 'Packages that track themselves', body: 'Sell multi-session packages and let checkout deduct sessions automatically.' },
    { title: 'Memberships with real value', body: 'Included treatments, a member discount and recurring revenue on your dashboard.' },
    { title: 'Know your busiest hours', body: 'A heatmap shows when you need more therapists on the floor.' },
  ], features: ['memberships', 'appointments', 'reporting'] },
  { slug: 'nail-salons', name: 'Nail salons', short: 'High volume, short services', title: 'Keep up with a full nail bar', intro: 'Many short appointments and lots of walk-ins: SnipForce keeps the queue moving and the numbers right.', points: [
    { title: 'Fast, repeatable checkout', body: 'Add services with quantities and take payment in seconds.' },
    { title: 'Technician performance', body: 'See revenue and visits per technician.' },
    { title: 'Loyalty that brings them back', body: 'Points on every visit, redeemable at checkout.' },
  ], features: ['pos', 'walk-ins', 'clients'] },
  { slug: 'beauty-studios', name: 'Beauty studios', short: 'Brows, lashes, makeup', title: 'Everything a growing beauty studio needs', intro: 'From a single room to several locations — bookings, clients, team and finances in one system.', points: [
    { title: 'Client history at your fingertips', body: 'See past treatments and notes before every appointment.' },
    { title: 'Grow into more rooms', body: 'Add staff and locations without changing systems.' },
    { title: 'Clean finances', body: 'Expenses, inventory and P&L included.' },
  ], features: ['clients', 'appointments', 'reporting'] },
  { slug: 'med-spas', name: 'Med spas & clinics', short: 'High-value treatments', title: 'Organised operations for aesthetic clinics', intro: 'High-value treatments demand accurate records, clear packages and a team that knows exactly what they can access.', points: [
    { title: 'Role-based access', body: 'Front desk, practitioners and managers each see only what they need.' },
    { title: 'Signed consent before treatment', body: 'Health questions and signatures collected on the client’s phone, with answers that need care flagged for the practitioner.' },
    { title: 'Treatment packages', body: 'Sell courses of treatments with expiry dates and automatic session tracking.' },
  ], features: ['clients', 'memberships', 'multi-location'] },
  { slug: 'massage-studios', name: 'Massage studios', short: 'Therapists and rooms', title: 'Simple software for massage studios', intro: 'Book therapists, sell packages and pay commission — without a complicated system.', points: [
    { title: 'Therapist schedules side by side', body: 'Staff view shows every therapist’s day in one screen.' },
    { title: 'Packages and memberships', body: 'Reward regular clients and smooth out revenue.' },
    { title: 'Payroll included', body: 'Fixed pay, commission or both.' },
  ], features: ['calendar', 'memberships', 'staff'] },
]

export const FAQ: { q: string; a: string }[] = [
  { q: 'How do I get started?', a: 'Book a demo. We walk you through SnipForce with your own services in mind, agree a plan that fits your locations and team, and set up your account with you. A guided setup then takes you through your business details, services and team — and everything can be changed later.' },
  { q: 'Can I use SnipForce in my country and currency?', a: 'Yes. Currency, time zone, tax rate and date format are all settings, and your prices can include tax or have it added at checkout. Your country is chosen when your account is set up, and SnipForce sets sensible defaults.' },
  { q: 'Does SnipForce process card payments?', a: 'SnipForce records payments by method — cash, card terminal, bank transfer, wallets or anything you configure — and works alongside your existing card terminal.' },
  { q: 'What happens to my data if I stop using SnipForce?', a: 'Your data stays yours. You can export clients, appointments, expenses and payroll to CSV at any time.' },
  { q: 'Can clients book online?', a: 'Yes. Every plan includes an online booking page with your logo and name. Clients only see times that are genuinely free, and bookings go straight into your calendar. Clients can use the page in English, Arabic, German, French, Spanish, Italian or Dutch.' },
  { q: 'Does SnipForce send appointment reminders?', a: 'Yes — automatic email reminders before each appointment, sent from your salon’s name, whenever the client’s email is known. You choose how far ahead (2 hours to 2 days). SMS or WhatsApp reminders can be added for your salon; they cost extra because phone networks charge for each message.' },
  { q: 'Can clients sign consent forms?', a: 'Yes. You write the questions, or start from an example and adapt it. Clients fill the form in and sign on their phone or your tablet, and the signed copy stays on their profile. Our examples are a starting point, not legal or medical advice.' },
  { q: 'Can my staff have their own logins?', a: 'Yes — as many logins as you need, at no extra cost. Create your own roles (cashier, receptionist, manager…), choose exactly which pages each role can open, and limit each login to one or more locations.' },
  { q: 'Can walk-ins join a queue without an app?', a: 'Yes. Customers check in on a tablet at your salon or from a link or QR code, and get a private tracking link that updates live. There’s no app to install and no paid messaging — they can share the link to WhatsApp themselves.' },
  { q: 'How much does it cost?', a: 'It depends on how many locations and team members you have. Book a demo or contact us and we’ll give you a quote for your business.' },
]
