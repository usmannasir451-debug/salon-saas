import { formatDateLong, formatDuration, formatTime } from './booking'

/**
 * Languages for the pages a salon's clients see (booking, managing a booking, forms).
 * The English text is the key, so English can never go missing, and tests/logic.test.ts
 * checks that every t('…') in CLIENT_FILES has an Arabic version. Text the salon wrote
 * (services, notes, policies, forms) is shown as written.
 */
export type ClientLang = 'en' | 'ar'
export const LANG_COOKIE = 'sf_lang'
export const CLIENT_FILES = [
  'app/book/[slug]/BookingFlow.tsx', 'app/book/[slug]/WaitlistJoin.tsx', 'app/book/[slug]/page.tsx',
  'app/my-booking/[token]/ManageBooking.tsx', 'app/my-booking/[token]/page.tsx',
  'app/form/[token]/FormPageView.tsx', 'app/form/[token]/page.tsx', 'components/forms/FormFill.tsx', 'components/forms/SignaturePad.tsx',
  'app/my/[slug]/page.tsx', 'app/my/[slug]/SignIn.tsx', 'app/my/[slug]/ClientApp.tsx', 'app/my/[slug]/Device.tsx', 'app/my/[slug]/shared.tsx', 'app/my/[slug]/connect/[token]/Connect.tsx',
  'lib/client-app/email.ts', 'lib/client-app/notify.ts',
]

/** What the client picked, else what the link asks for, else the browser's first language. */
export function pickLang(cookie: string | null | undefined, param: string | null | undefined, acceptLanguage: string | null | undefined): ClientLang {
  for (const v of [cookie, param]) if (v === 'ar' || v === 'en') return v
  return /^\s*ar\b/i.test(acceptLanguage ?? '') ? 'ar' : 'en'
}

type Vars = Record<string, string | number>
const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s)

/** Arabic counts: one, two, 3–10 and 11+ are all said differently. */
const arCount = (n: number, one: string, two: string, few: string, many: string) =>
  n === 1 ? one : n === 2 ? two : `${n} ${n % 100 >= 3 && n % 100 <= 10 ? few : many}`
const arMinutes = (n: number) => arCount(n, 'دقيقة واحدة', 'دقيقتان', 'دقائق', 'دقيقة')
const arHours = (n: number) => arCount(n, 'ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة')

export type ClientText = ReturnType<typeof clientText>
export function clientText(lang: ClientLang) {
  const ar = lang === 'ar'
  return {
    lang,
    dir: (ar ? 'rtl' : 'ltr') as 'rtl' | 'ltr',
    t: (en: string, vars?: Vars) => fill(ar ? AR[en] ?? en : en, vars),
    // the usual calendar and digits: "ar-SA" alone would switch to the Hijri calendar
    locale: (salon: string) => (ar ? 'ar-u-ca-gregory-nu-latn' : salon),
    date: (iso: string, salon: string) => formatDateLong(iso, ar ? 'ar-u-ca-gregory-nu-latn' : salon),
    time: (hhmm: string, fmt: '12h' | '24h') => { const s = formatTime(hhmm, fmt); return ar ? s.replace('AM', 'ص').replace('PM', 'م') : s },
    duration: (min: number) => {
      if (!ar) return formatDuration(min)
      const h = Math.floor(min / 60), m = min % 60
      return [h ? arHours(h) : '', m || !h ? arMinutes(m) : ''].filter(Boolean).join(' و')
    },
    minutes: (n: number) => (ar ? arMinutes(n) : `${n} min`),
    hours: (n: number) => (ar ? arHours(n) : `${n} ${n === 1 ? 'hour' : 'hours'}`),
    services: (n: number) => (ar ? arCount(n, 'خدمة واحدة', 'خدمتان', 'خدمات', 'خدمة') : `${n} service${n > 1 ? 's' : ''}`),
  }
}

export const AR: Record<string, string> = {
  // booking page
  'Online booking isn’t available': 'الحجز عبر الإنترنت غير متاح',
  'This booking link is incorrect or the business has paused online bookings. Please contact them directly.': 'رابط الحجز غير صحيح أو أن الصالون أوقف الحجز عبر الإنترنت مؤقتًا. يُرجى التواصل معه مباشرة.',
  'Powered by SnipForce': 'بواسطة SnipForce',
  'Online booking is being set up. Please check back soon.': 'يجري إعداد الحجز عبر الإنترنت. يُرجى المحاولة لاحقًا.',
  'Services': 'الخدمات', 'Team member': 'الموظف', 'Date & time': 'التاريخ والوقت', 'Your details': 'بياناتك',
  'Book an appointment': 'احجز موعدًا', 'Online booking': 'الحجز عبر الإنترنت', 'Booking progress': 'مراحل الحجز', 'Back': 'رجوع',
  'Choose your services': 'اختر الخدمات', 'Location': 'الفرع', 'More services': 'خدمات أخرى',
  'Prices include {tax}': 'الأسعار شاملة {tax}', 'tax': 'الضريبة',
  'Free': 'مجانًا', 'from {price}': 'من {price}', '(optional)': '(اختياري)', 'pick any': 'يمكن اختيار أكثر من واحد',
  'Please choose one to continue': 'يُرجى اختيار خيار واحد للمتابعة',
  'Who would you like?': 'من تفضّل؟',
  'These services are done by different team members — choose for each, or leave it to us.': 'يقدّم هذه الخدمات موظفون مختلفون. اختر لكل خدمة أو اترك الاختيار لنا.',
  'Choose a team member for each service.': 'اختر موظفًا لكل خدمة.',
  'Anyone available': 'أي موظف متاح', 'Most availability': 'أكثر المواعيد توفرًا',
  'Nobody is available for this service online. Please call {salon}.': 'لا يوجد من يقدّم هذه الخدمة عبر الإنترنت. يُرجى الاتصال بـ {salon}.',
  'Use one person for everything': 'موظف واحد لكل الخدمات', 'Choose a different person for each service': 'اختر موظفًا مختلفًا لكل خدمة',
  'Pick a date and time': 'اختر التاريخ والوقت',
  'No opening hours are set for this location yet. Please contact the business.': 'لم تُحدَّد ساعات العمل لهذا الفرع بعد. يُرجى التواصل مع الصالون.',
  'Couldn’t load times. Please try again.': 'تعذّر تحميل المواعيد. يُرجى المحاولة مرة أخرى.',
  'No times left on this day. Try another day.': 'لا توجد مواعيد متبقية في هذا اليوم. جرّب يومًا آخر.',
  'No times left on this day with {name}. Try another day or “Anyone available”.': 'لا توجد مواعيد متبقية في هذا اليوم مع {name}. جرّب يومًا آخر أو «أي موظف متاح».',
  'No times left on this day with the people you chose. Try another day or “Anyone available”.': 'لا توجد مواعيد متبقية في هذا اليوم مع من اخترتهم. جرّب يومًا آخر أو «أي موظف متاح».',
  'Morning': 'صباحًا', 'Afternoon': 'بعد الظهر', 'Evening': 'مساءً', 'After midnight': 'بعد منتصف الليل', '(after midnight)': '(بعد منتصف الليل)',
  'Your visit': 'زيارتك', 'with {name}': 'مع {name}', 'our team': 'فريقنا',
  'Full name': 'الاسم الكامل', 'Mobile number': 'رقم الجوال', 'Email': 'البريد الإلكتروني', 'Email (for your confirmation)': 'البريد الإلكتروني (لإرسال التأكيد)',
  'We’ll send your appointment reminder here by text message. Your phone company’s rates may apply. Reply STOP to opt out.': 'سنرسل تذكيرًا بموعدك إلى هذا الرقم برسالة نصية. قد تُطبَّق رسوم شركة الاتصالات. أرسل STOP لإيقاف الرسائل.',
  'We’ll send your appointment reminder here by WhatsApp. Reply STOP to opt out.': 'سنرسل تذكيرًا بموعدك إلى هذا الرقم عبر واتساب. أرسل STOP لإيقاف الرسائل.',
  'Notes': 'ملاحظات', 'Anything we should know?': 'هل هناك ما تودّ إخبارنا به؟',
  'Booking policy': 'سياسة الحجز', 'I’ve read and agree to the booking policy': 'قرأتُ سياسة الحجز وأوافق عليها',
  'Email me offers and news from {salon}. You can unsubscribe at any time.': 'أرسلوا إليّ عروض وأخبار {salon} بالبريد الإلكتروني. يمكنك إلغاء الاشتراك في أي وقت.',
  'Confirm booking': 'تأكيد الحجز', 'Request booking': 'طلب الحجز',
  'Your appointment is confirmed straight away.': 'يُؤكَّد موعدك فورًا.', '{salon} will confirm your request.': 'سيؤكد {salon} طلبك.',
  'Your details are only shared with {salon}.': 'لا تُشارَك بياناتك إلا مع {salon}.',
  'You’re booked!': 'تم حجز موعدك!', 'Request sent': 'تم إرسال الطلب', 'See you soon at {salon}.': 'نراك قريبًا في {salon}.',
  '{salon} will confirm your appointment shortly.': 'سيؤكد {salon} موعدك قريبًا.', 'We’ve emailed you the details.': 'أرسلنا إليك التفاصيل بالبريد الإلكتروني.',
  // online deposits
  'Pay now': 'ادفع الآن', 'Pay at the salon': 'يُدفع في الصالون', 'Continue to payment': 'المتابعة إلى الدفع', 'Paid online': 'مدفوع عبر الإنترنت', 'Returned to your card': 'أُعيد إلى بطاقتك',
  'Cancel at least {hours} before your visit and you get this money back. After that the salon keeps it.': 'إذا ألغيت قبل موعدك بـ {hours} على الأقل يُعاد إليك هذا المبلغ. بعد ذلك يحتفظ به الصالون.',
  'Cancel before your visit starts and you get this money back.': 'إذا ألغيت قبل بدء موعدك يُعاد إليك هذا المبلغ.',
  'You pay by card on Stripe’s secure page. The salon never sees your card number.': 'تدفع بالبطاقة على صفحة Stripe الآمنة. لا يرى الصالون رقم بطاقتك أبدًا.',
  'Your appointment is confirmed as soon as you’ve paid.': 'يتأكد موعدك فور إتمام الدفع.',
  '{salon} will confirm your request. If they can’t, you get all your money back.': 'سيؤكد {salon} طلبك. وإن تعذّر ذلك يُعاد إليك المبلغ كاملًا.',
  'Waiting for your payment': 'بانتظار الدفع',
  'Payment received. You’re booked!': 'تم استلام الدفع. تم حجز موعدك!',
  'Payment received. The salon will confirm your appointment. If they can’t, you get all your money back.': 'تم استلام الدفع. سيؤكد الصالون موعدك، وإن تعذّر ذلك يُعاد إليك المبلغ كاملًا.',
  'Pay {amount} to complete your booking': 'ادفع {amount} لإتمام حجزك',
  'We’re holding this time for you for 30 minutes. You pay by card on Stripe’s secure page.': 'نحتفظ لك بهذا الموعد لمدة 30 دقيقة. تدفع بالبطاقة على صفحة Stripe الآمنة.',
  'We’re checking your payment': 'نتحقق من الدفع', 'This can take a minute. If you’ve paid, you don’t need to do anything.': 'قد يستغرق ذلك دقيقة. إذا كنت قد دفعت فلا حاجة لأي إجراء.', 'Check again': 'تحقق مرة أخرى',
  'This booking wasn’t paid, so the time was given back': 'لم يُدفع هذا الحجز، لذلك أصبح الموعد متاحًا لغيرك', 'You haven’t been charged.': 'لم يُخصم منك أي مبلغ.', 'Book another time': 'احجز موعدًا آخر',
  'Your bank usually shows the returned money within 5 to 10 days.': 'يظهر المبلغ المُعاد في حسابك عادةً خلال 5 إلى 10 أيام.',
  '{amount} goes back to your card.': 'يُعاد {amount} إلى بطاقتك.', 'It’s too late for a refund: the salon keeps the {amount} you paid online.': 'فات موعد استرداد المبلغ: يحتفظ الصالون بمبلغ {amount} الذي دفعته عبر الإنترنت.',
  'This business now asks for a deposit. Please refresh the page and try again.': 'يطلب هذا النشاط الآن عربونًا. يُرجى تحديث الصفحة والمحاولة مرة أخرى.',
  'Too many cards were declined. Please contact the business to book.': 'رُفضت بطاقات كثيرة. يُرجى التواصل مع النشاط للحجز.',
  'The payment page couldn’t be opened. Please try again in a few minutes or contact the business.': 'تعذّر فتح صفحة الدفع. يُرجى المحاولة بعد بضع دقائق أو التواصل مع النشاط.',
  'When': 'الموعد', 'With': 'مع', 'Price': 'السعر', 'Where': 'المكان',
  'One more thing before your visit': 'خطوة أخيرة قبل زيارتك', 'Fill in the form': 'املأ النموذج', 'Fill in the forms': 'املأ النماذج',
  'Please fill in before your visit: {names}': 'يُرجى التعبئة قبل زيارتك: {names}',
  'Add to calendar': 'أضف إلى التقويم', 'Change or cancel': 'تغيير أو إلغاء', 'Book another appointment': 'احجز موعدًا آخر',
  'Need to change something? Call': 'هل تريد تغيير شيء؟ اتصل على',
  'Your appointment': 'موعدك', 'No services selected yet.': 'لم تُختَر أي خدمة بعد.', '{name} (anyone available)': '{name} (أي موظف متاح)', 'Choose a team member': 'اختر موظفًا',
  'Total': 'الإجمالي', 'Continue': 'متابعة', 'Select a service': 'اختر خدمة', 'Online booking by SnipForce': 'الحجز عبر الإنترنت من SnipForce',
  'Network error — please check your connection and try again.': 'خطأ في الاتصال. تحقق من الإنترنت وحاول مرة أخرى.',
  // why a booking didn't go through (lib/booking.ts BOOKING_ERRORS)
  'Sorry — that time was just taken. Please pick another time.': 'عذرًا، حُجز هذا الوقت للتو. يُرجى اختيار وقت آخر.',
  'You already have several upcoming bookings here. Please contact the business to book more.': 'لديك عدة حجوزات قادمة هنا. يُرجى التواصل مع الصالون لحجز المزيد.',
  'This business is receiving a lot of bookings right now. Please try again in a few minutes.': 'يستقبل الصالون حجوزات كثيرة الآن. يُرجى المحاولة بعد بضع دقائق.',
  'Please enter your full name.': 'يُرجى إدخال اسمك الكامل.', 'Please enter a valid phone number.': 'يُرجى إدخال رقم هاتف صحيح.',
  'Please enter a valid email address.': 'يُرجى إدخال بريد إلكتروني صحيح.', 'Please enter your email address.': 'يُرجى إدخال بريدك الإلكتروني.',
  'Online booking is not available for this business right now.': 'الحجز عبر الإنترنت غير متاح لهذا الصالون حاليًا.',
  'Please answer the questions for your services.': 'يُرجى الإجابة عن أسئلة الخدمات المختارة.',
  'Please choose a team member for each service.': 'يُرجى اختيار موظف لكل خدمة.', 'Please accept the booking policy to continue.': 'يُرجى الموافقة على سياسة الحجز للمتابعة.',
  'Something went wrong. Please try again.': 'حدث خطأ ما. يُرجى المحاولة مرة أخرى.',
  // waitlist
  'Please pick dates within the booking window.': 'يُرجى اختيار تواريخ ضمن فترة الحجز المتاحة.', 'Please enter your name and a phone number.': 'يُرجى إدخال اسمك ورقم هاتفك.',
  'You’re already on the waitlist a few times — the salon will be in touch.': 'اسمك مسجّل بالفعل في قائمة الانتظار عدة مرات، وسيتواصل معك الصالون.',
  'The waitlist isn’t available right now.': 'قائمة الانتظار غير متاحة حاليًا.',
  'You’re on the waitlist. The salon will contact you if a time opens up — no booking is made until they confirm with you.': 'أُضيف اسمك إلى قائمة الانتظار. سيتواصل معك الصالون إذا توفّر موعد، ولا يُعدّ الموعد محجوزًا حتى يؤكده معك.',
  'Join the waitlist for this day': 'انضم إلى قائمة الانتظار لهذا اليوم', 'Join the waitlist': 'انضم إلى قائمة الانتظار', 'Dates': 'التواريخ',
  'Only this day': 'هذا اليوم فقط', 'This day + 2 days': 'هذا اليوم ويومان بعده', 'Within a week': 'خلال أسبوع', 'Within 2 weeks': 'خلال أسبوعين',
  'Time of day': 'الفترة', 'Any time': 'أي وقت', 'Your name': 'اسمك', 'Phone': 'الهاتف', 'Email (optional)': 'البريد الإلكتروني (اختياري)',
  'Anything we should know? (optional)': 'هل هناك ما تودّ إخبارنا به؟ (اختياري)', 'Add me to the waitlist': 'أضفني إلى قائمة الانتظار',
  // managing a booking
  'This link isn’t valid': 'هذا الرابط غير صالح', 'Please use the link in your latest email from the salon, or contact them directly.': 'يُرجى استخدام الرابط في آخر رسالة من الصالون أو التواصل معه مباشرة.',
  'It’s too close to your appointment to change it online. Please call the salon.': 'اقترب موعدك ولا يمكن تغييره عبر الإنترنت. يُرجى الاتصال بالصالون.',
  'That time was just taken. Please pick another.': 'حُجز هذا الوقت للتو. يُرجى اختيار وقت آخر.', 'This appointment can’t be changed online.': 'لا يمكن تغيير هذا الموعد عبر الإنترنت.',
  'Too many changes — please call the salon.': 'تغييرات كثيرة. يُرجى الاتصال بالصالون.',
  'Thanks — the salon knows you’re coming.': 'شكرًا لك، أبلغنا الصالون بحضورك.', 'Your appointment is cancelled.': 'أُلغي موعدك.', 'Your appointment has been moved.': 'تم تغيير موعدك.',
  '{date} at {time}': '{date}، {time}', 'Hi {name},': 'مرحبًا {name}،', 'Length': 'المدة', 'Status': 'الحالة',
  'Cancelled': 'ملغى', 'Completed': 'مكتمل', 'Waiting for the salon to confirm': 'بانتظار تأكيد الصالون', 'Confirmed — see you then': 'مؤكد، نراك حينها', 'Booked': 'محجوز',
  'Please fill in before your visit': 'يُرجى التعبئة قبل زيارتك', 'Your forms are done': 'اكتملت نماذجك', 'Fill in': 'املأ', 'Signed': 'تم التوقيع',
  'I’ll be there': 'سأحضر', 'Change date or time': 'تغيير التاريخ أو الوقت', 'Cancel appointment': 'إلغاء الموعد',
  'To change or cancel, please contact the salon.': 'للتغيير أو الإلغاء يُرجى التواصل مع الصالون.',
  'Changes online are possible up to {hours} before. Please contact the salon.': 'يمكن التغيير عبر الإنترنت حتى {hours} قبل الموعد. يُرجى التواصل مع الصالون.',
  'Cancel this appointment?': 'هل تريد إلغاء هذا الموعد؟', 'This can’t be undone online.': 'لا يمكن التراجع عن ذلك عبر الإنترنت.', 'Keep it': 'الاحتفاظ به', 'Yes, cancel': 'نعم، إلغاء',
  'Pick a new day': 'اختر يومًا جديدًا', 'No times on this day. Try another.': 'لا توجد مواعيد في هذا اليوم. جرّب يومًا آخر.', 'Move appointment': 'تغيير الموعد',
  // forms
  'This form isn’t available': 'هذا النموذج غير متاح', 'It may no longer be needed. Please ask the salon for a new link.': 'ربما لم يعد مطلوبًا. يُرجى طلب رابط جديد من الصالون.',
  'No connection. Your answers are still here: please try again.': 'لا يوجد اتصال. إجاباتك ما زالت محفوظة هنا، يُرجى المحاولة مرة أخرى.',
  'Thank you': 'شكرًا لك', 'This form is already signed': 'تم توقيع هذا النموذج من قبل', 'Please hand the device back to the team.': 'يُرجى إعادة الجهاز إلى فريق الصالون.',
  '{salon} has your form. If anything changes before your visit, please tell them.': 'وصل نموذجك إلى {salon}. إذا تغيّر أي شيء قبل زيارتك، يُرجى إبلاغهم.',
  'You can ask the salon for a copy at any time.': 'يمكنك طلب نسخة من الصالون في أي وقت.', 'Your answers go only to {salon}.': 'لا تصل إجاباتك إلا إلى {salon}.',
  'Yes': 'نعم', 'No': 'لا', 'Please give details': 'يُرجى ذكر التفاصيل', 'Please answer this question.': 'يُرجى الإجابة عن هذا السؤال.',
  'Please read before you sign': 'يُرجى القراءة قبل التوقيع', 'Your full name': 'اسمك الكامل', 'Your signature': 'توقيعك', 'Please sign in the box.': 'يُرجى التوقيع داخل المربع.',
  'I agree and submit': 'أوافق وأرسل', 'Submit': 'إرسال',
  'Signature box': 'مربع التوقيع', 'Sign here with your finger or mouse': 'وقّع هنا بإصبعك أو بالفأرة', 'Clear': 'مسح', 'Use my typed name as my signature': 'استخدام اسمي المكتوب توقيعًا لي',
  'This form is no longer needed. Please ask the salon.': 'لم يعد هذا النموذج مطلوبًا. يُرجى سؤال الصالون.',
  'The salon has just updated this form. Please read the new version and sign again.': 'حدّث الصالون هذا النموذج للتو. يُرجى قراءة النسخة الجديدة والتوقيع مرة أخرى.',
  'This form is already signed.': 'تم توقيع هذا النموذج من قبل.', 'Please answer the marked questions.': 'يُرجى الإجابة عن الأسئلة المحددة.',
  'One of the answers isn’t valid. Please check them.': 'إحدى الإجابات غير صحيحة. يُرجى مراجعتها.', 'Enter the full name.': 'أدخل الاسم الكامل.',
  'The signature couldn’t be read. Please clear it and sign again.': 'تعذّرت قراءة التوقيع. يُرجى مسحه والتوقيع مرة أخرى.', 'Too many tries. Please ask the salon for help.': 'محاولات كثيرة. يُرجى طلب المساعدة من الصالون.',
  // the client app
  'This app isn’t available': 'هذا التطبيق غير متاح', 'Please ask the salon for the right link.': 'يُرجى طلب الرابط الصحيح من الصالون.',
  'Your visits, bookings and balances in one place.': 'زياراتك وحجوزاتك وأرصدتك في مكان واحد.', 'Your email': 'بريدك الإلكتروني',
  'Use the email the salon has for you.': 'استخدم البريد الإلكتروني المسجّل لدى الصالون.', 'Email me a code': 'أرسل لي رمزًا',
  'If {salon} has this email for you, a 6-digit code is on its way to:': 'إذا كان هذا البريد مسجّلًا لدى {salon}، فسيصلك رمز من 6 أرقام على:',
  'Code from the email': 'الرمز من البريد الإلكتروني', 'Sign in': 'تسجيل الدخول', 'Change email': 'تغيير البريد', 'Send a new code': 'إرسال رمز جديد',
  'No code, or no email with the salon? Ask the team to open the app for you: they can do it on the spot.': 'لم يصلك الرمز، أو ليس لك بريد لدى الصالون؟ اطلب من الفريق فتح التطبيق لك، ويمكنهم ذلك فورًا.',
  'Book without signing in': 'احجز دون تسجيل الدخول',
  'That code isn’t right or has expired. Check the latest email, or ask for a new code.': 'الرمز غير صحيح أو انتهت صلاحيته. راجع أحدث رسالة أو اطلب رمزًا جديدًا.',
  'This link has already been used or has expired. Please ask the salon for a new one.': 'استُخدم هذا الرابط من قبل أو انتهت صلاحيته. يُرجى طلب رابط جديد من الصالون.',
  'Too many tries. Please wait a few minutes.': 'محاولات كثيرة. يُرجى الانتظار بضع دقائق.', 'Please enter a valid date.': 'يُرجى إدخال تاريخ صحيح.',
  'You’ve already rated this visit.': 'لقد قيّمت هذه الزيارة من قبل.', 'Signing in isn’t possible right now. Please try again later.': 'لا يمكن تسجيل الدخول الآن. يُرجى المحاولة لاحقًا.',
  'This opens your own visits, bookings and balances on this phone.': 'يفتح هذا زياراتك وحجوزاتك وأرصدتك على هذا الهاتف.', 'Open my app': 'افتح تطبيقي', 'Sign in with email': 'تسجيل الدخول بالبريد الإلكتروني',
  '{code} is your code for {salon}': '{code} هو رمزك لدى {salon}', 'Your sign-in code': 'رمز تسجيل الدخول',
  'Enter this code in the {salon} app. It works for 10 minutes.': 'أدخل هذا الرمز في تطبيق {salon}. يعمل لمدة 10 دقائق.',
  'Didn’t ask for this? You can ignore this email. Never share the code with anyone, including the salon.': 'لم تطلب هذا؟ يمكنك تجاهل الرسالة. لا تشارك الرمز مع أي شخص، حتى الصالون.',
  'Your appointment: {when}': 'موعدك: {when}', 'Your appointment is confirmed: {when}': 'تم تأكيد موعدك: {when}',
  'Home': 'الرئيسية', 'Visits': 'الزيارات', 'Balance': 'الرصيد', 'My details': 'بياناتي', 'Menu': 'القائمة',
  'Showing only the bookings you made with this email': 'تظهر فقط الحجوزات التي أجريتها بهذا البريد',
  'To see all your visits and balances, ask the team at your next visit to confirm your email. It protects your history from others.': 'لعرض كل زياراتك وأرصدتك، اطلب من الفريق في زيارتك القادمة تأكيد بريدك. هذا يحمي سجلّك من الآخرين.',
  'Wallet': 'المحفظة', 'Rewards': 'المكافآت', 'Prepaid services left': 'خدمات مدفوعة متبقية', 'Hi {name}': 'مرحبًا {name}',
  'Nothing booked yet': 'لا يوجد حجز بعد', 'Your last visit was on {date}.': 'كانت زيارتك الأخيرة يوم {date}.', 'Your next appointment will show here.': 'سيظهر موعدك القادم هنا.',
  'Call to book': 'اتصل للحجز', 'View': 'عرض', 'Same as last time?': 'مثل المرة السابقة؟', 'Book again': 'احجز مجددًا',
  'You’re checked in': 'تم تسجيل وصولك', 'Today': 'اليوم', 'Tomorrow': 'غدًا', 'Next visit': 'زيارتك القادمة',
  'Your visits': 'زياراتك', 'Your visits will show here after you’ve been in.': 'ستظهر زياراتك هنا بعد حضورك.', 'Show older visits': 'عرض الزيارات الأقدم',
  'Visit': 'زيارة', 'Refunded': 'مُسترد', 'Receipt': 'الإيصال', 'How was it?': 'كيف كانت؟', 'You gave {n} of 5 stars': 'أعطيت {n} من 5 نجوم', '{n} of 5 stars': '{n} من 5 نجوم',
  'Anything to add? (optional)': 'هل تودّ إضافة شيء؟ (اختياري)', 'Only the salon sees this.': 'لا يرى هذا إلا الصالون.', 'Send': 'إرسال',
  'Added to wallet': 'إضافة إلى المحفظة', 'Paid at the salon': 'دفع في الصالون', 'Refund to wallet': 'استرداد إلى المحفظة', 'Change kept': 'الباقي محفوظ', 'Adjusted by the salon': 'تعديل من الصالون', 'Moved from your membership': 'منقول من عضويتك',
  'Your balance': 'رصيدك', 'Pay with it at the salon. Top up at the front desk.': 'ادفع به في الصالون. يمكنك الشحن لدى الاستقبال.',
  'You earn {pct}% back on each visit. Ask to use it when you pay.': 'تكسب {pct}% من كل زيارة. اطلب استخدامها عند الدفع.', 'Ask to use it when you pay.': 'اطلب استخدامها عند الدفع.',
  'Paused': 'متوقفة مؤقتًا', 'Renews on {date}': 'تتجدد في {date}', '{pct}% off other services': 'خصم {pct}% على الخدمات الأخرى', 'Use by {date}': 'صالحة حتى {date}', '{n} left': 'متبقٍ {n}', 'All used': 'استُخدمت بالكامل',
  'Name': 'الاسم', 'Birthday': 'تاريخ الميلاد', 'Save': 'حفظ', 'To change your name or phone number, ask the salon.': 'لتغيير اسمك أو رقم هاتفك، تواصل مع الصالون.',
  'Offers and news by email': 'العروض والأخبار بالبريد الإلكتروني', 'Booking emails still arrive when this is off.': 'تستمر رسائل الحجز بالوصول عند إيقافها.',
  'Others with your email': 'آخرون يستخدمون بريدك', 'Switch to {name}': 'الانتقال إلى {name}', 'Sign out': 'تسجيل الخروج',
  'Not added': 'غير مضاف', 'Change': 'تغيير', 'Add': 'إضافة', 'New email': 'البريد الجديد', 'Cancel': 'إلغاء',
  'Keep this on your home screen': 'احتفظ به على شاشتك الرئيسية', 'In Safari, tap Share, then “Add to Home Screen”. It opens like an app.': 'في Safari اضغط «مشاركة» ثم «إضافة إلى الشاشة الرئيسية»، وسيفتح كأنه تطبيق.',
  'It opens like an app and takes almost no space.': 'يفتح كأنه تطبيق ولا يشغل مساحة تُذكر.', 'Install': 'تثبيت', 'Not now': 'ليس الآن',
  'This browser couldn’t turn on notifications.': 'تعذّر تفعيل الإشعارات في هذا المتصفح.', 'Notifications are blocked. Allow them for this site in your phone’s settings.': 'الإشعارات محظورة. اسمح بها لهذا الموقع من إعدادات هاتفك.',
  'Add the app to your home screen first, then open it from there.': 'أضف التطبيق إلى شاشتك الرئيسية أولًا، ثم افتحه منها.', 'We remind you before each appointment.': 'نذكّرك قبل كل موعد.', 'Appointment reminders on this phone': 'تذكير بالمواعيد على هذا الهاتف',
  'Back to my visits': 'العودة إلى زياراتي', 'See all your visits and bookings in one place': 'شاهد كل زياراتك وحجوزاتك في مكان واحد',
}
