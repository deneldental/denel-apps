# Chapter 2 — Receptionist: the patient's visit and the front desk

This chapter is for the **receptionist**: the person at the front desk who finds and registers patients,
books them in, checks them in, takes their payments and keeps the day's work in order. Follow it from the
top, with a practice patient first. At the end you can take a patient from the first phone call to the
receipt, and you know the rest of the front desk's work.

*The pictures were taken on a practice copy of the system. The people in them (Sarah, Dr. Mathias Elorm,
Akosua Boateng and the child Kwabena Boateng, and a few other sample patients and doctors), their prices
and their phone numbers are samples; real contact details are blurred. The address bar is not shown. Use
the addresses your technical contact gives you.*

## How this chapter is laid out

Sections 1 to 27 each have the same four parts, so you can find your place quickly:

1. **A grey box** that says who does the job, when, and the rule to follow.
2. **Steps**, numbered, with pictures.
3. **Check that it worked** — what you should see when it is right.
4. **Mistakes to avoid.**

Many jobs are shared with another person. Where the doctor, the patient or the administrator takes over,
a line that starts with **Hand-off** says what they do next.

Some buttons send **real text messages**. The steps name each tick-box that sends one. Most start ticked,
and you leave them ticked for a real patient; a few start unticked, and the step says so. In the pictures
some are unticked, because the practice copy sends its texts to real phones.

## What you need before you start

- A **login the administrator made for you**: your e-mail and a first password. At your first sign-in you
  choose your own password, which nobody else knows (chapter 1, sections 12 and 13).
- The **address of the clinic portal**, from your technical contact.
- The administrator's set-up from chapter 1 finished: the text-message account (section 2), Clinic Info
  with the clinic's phone and address (sections 4 and 17), the payment methods (section 6), the services
  and prices (section 8), the appointment types (section 10) and at least one doctor (section 11). The
  visit sections (5 to 18) cannot be done without a doctor and a price list.

## The map of one visit

1. **You** find the patient or register a new one, and book the visit (sections 1 to 5). The patient
   confirms by text (6); you move or cancel the booking if the plan changes (7).
2. **When the patient arrives**, you check in and take the fee (8 and 9), or record a walk-in (10), and
   you seat the patient (11).
3. **The doctor** examines the patient and prices the work in an **estimate**; you confirm it and take the
   payment (12), arrange a payment plan when the patient needs one (13) and send work to the lab (14).
4. **You** complete the visit, collect what is still owed, give receipts (15 to 17) and book the
   follow-up (18).

## Contents

**Part A — The patient's record**

1. Find a patient
2. Register a new patient: an adult, or a child with a guardian
3. Correct a patient's details
4. Keep a patient's papers: ID, insurance card, consent

**Part B — Booking, arrival and the chair**

5. Book an appointment
6. The confirmation text and the patient's answer
7. Change a booking: reschedule, cancel, no-show
8. The patient arrives: check in and take the fee
9. Check in another way: no payment, or a payment plan
10. A walk-in with no booking
11. Seat the patient

**Part C — Money and the end of the visit**

12. Confirm the estimate and take the payment
13. A payment plan
14. Send work to the lab
15. Complete the visit
16. Collect the balance
17. Receipts, statements, reversals and refunds
18. The follow-up, reminders and the payment reminder

**Part D — The rest of the front desk's work**

19. Your Overview and the Activities list
20. Scheduled reminders and blocking a doctor's time
21. Orthodontic consent: filing a signed scan
22. The Store, Inventory and the Catalog
23. Expenses and petty cash
24. The Payments & Ledger pages
25. The daily report
26. Propose a service or a price change
27. My profile, and the Messaging entry

Then two lists close the chapter: **Before the clinic goes live** and **Not in this chapter**.

---

## 1. Find a patient

> **Who does it:** the receptionist.
>
> **When:** whenever a patient calls or arrives, and always before you register a new patient, book a
> visit, take a payment or open papers.
>
> **The rule:** every patient has **one** record, with a patient ID such as FD-2611-ZU6N. Search first;
> register only when the search finds nothing. Patients an administrator has **archived** are not shown to
> you at all.

### Steps

1. In the menu choose **Patient Records**. The list shows each patient's **Patient ID**, **Name**,
   **Phone**, **Gender**, **Date of Birth** (with the age), **Category** (Adult or Child) and **Tags**.
   Under a child's name it shows **Guardian:** and the guardian's name.

   ![Patient Records: the list](screenshots/ch02-01-patient-records-list.png)

2. Click the box **Search by name, ID, phone…** and type part of the name (for example *dan*), part of
   the patient ID (for example *34X7*) or part of the phone number. The list narrows as you type, and the
   number above the table (for example **2 total**) says how many patients match.

   ![Searching for part of a name](screenshots/ch02-02-search-by-name.png)

3. Under the box, the coloured **tag chips** (**External**, **Insurance**, **New Patient**, **Ortho**,
   **Pediatric**, **Pending Balance**, **Recall Due**, **VIP**) each show how many patients carry that
   tag. Press a chip to list only those patients; press **Clear** to see everyone again.

   ![The Pediatric tag chip pressed](screenshots/ch02-03-tag-chip-pediatric.png)

4. Click a patient's row, or open the three dots at its end and choose **View**, to open the patient's
   record. The three dots also offer **Edit** (section 3).
5. If nothing matches, the table says **No patients found.** Check the spelling, try the phone number or
   the ID, and only then register a new patient (section 2).

   ![A search that finds nobody](screenshots/ch02-04-search-not-found.png)

**Archived patients.** Only an administrator can see patients who have been archived. Your Patient Records
page has no **Active** and **Archived** tabs: you always see the active patients. A patient an
administrator has archived does not show in your list or your search. If you cannot find a patient who
should be there, ask an administrator before you register anyone again.

### Check that it worked

- The patient you wanted shows in the list.
- After you open the row, the card on the right shows the patient's name and ID.

### Mistakes to avoid

- Do not register a new record because one spelling found nothing. Try part of the name, the ID and the
  phone number first.
- Keep the screen out of sight of the waiting room: the list shows names, phone numbers and dates of
  birth.

---

## 2. Register a new patient: an adult, or a child with a guardian

> **Who does it:** the receptionist.
>
> **When:** the first time a person comes to the clinic, after a search (section 1) has found no record.
>
> **The rule:** **registering a patient sends a welcome text at once**, to the patient's phone, or to the
> **guardian's** phone for a child. You cannot switch it off, so check the number before you press
> **Register Patient**. A patient's whole name can be used **once**, whatever the capital letters.

### Steps

**For an adult**

1. In **Patient Records** press **Add Patient**. The sheet **Add New Patient** opens and says: "Fill in
   the patient's details. A welcome SMS will be sent upon registration."
2. Leave **Patient Category** on **Adult**. Fill in **Full Name**, **Phone Number** (the flag shows
   Ghana; type the number the way the patient says it), **Date of Birth**, **Gender**, **Occupation** and
   **Address**. These have a red star. **Age** is worked out for you and **Nationality** starts as
   Ghanaian. Under **How did you hear about us?** choose **Friend / Family**, **Social Media**,
   **Google Search** or **Others**. The **Tags** can stay empty.

   ![Add New Patient: an adult](screenshots/ch02-05-add-patient-adult.png)

3. Press **Register Patient**, at the foot of the sheet. The welcome text is sent at once. The screen says
   **Patient created. Welcome SMS sent.** and the patient is at the top of the list with a new ID.

   The sheet has no box for an e-mail address. You add one afterwards (section 3).

   If the welcome text could not be sent, the screen shows a warning that says why (**Patient created. The
   welcome text was not sent:** and the reason). The patient is saved all the same.

**If the name is already used,** for an adult or a child, a red message says **A patient with the name
"…" already exists.**, the sheet stays open, nothing is saved and no text is sent. It works the same with
other capital letters (typing *melarc* found *Melarc*). Search for the patient (section 1) and use the
record that exists. If two different people really have the same name, write one of them with a middle
name or an initial, so the two records can be told apart.

![A name that is already used is refused](screenshots/ch02-06-duplicate-name-refused.png)

**For a child**

4. Press **Add Patient** and, under **Patient Category**, choose **Child**. The sheet now has two steps:
   **1 Child Info** and **2 Guardian Info**.
5. On **1 Child Info**, type the child's **Full Name** and **Date of Birth** (**Age** is worked out),
   choose the **Gender**, then press **Next**.

   ![Add New Patient: a child, step 1](screenshots/ch02-07-add-patient-child-step1.png)

6. On **2 Guardian Info**, type the **Guardian Name**, **Guardian Phone**, **Guardian Occupation** and
   **Guardian Address**, and choose how they heard about the clinic. **Previous** goes back to **1 Child
   Info**.

   ![Add New Patient: a child, step 2, the guardian](screenshots/ch02-08-add-patient-child-guardian.png)

7. Press **Register Patient**. The same message appears and the welcome text goes to the **guardian's
   phone**. The child is in the list with the **Pediatric** tag, which the system adds by itself, and the
   words **Guardian:** and the guardian's name under the child's name.

   ![The new patients in the list](screenshots/ch02-09-patient-registered.png)

### Check that it worked

- The screen says **Patient created. Welcome SMS sent.**
- The new row shows an ID like FD-2611-VBB5, the right **Category** and, for a child, **Pediatric** and the
  guardian.

### Mistakes to avoid

- Do not register someone who is already in the list: search first (section 1).
- Type only a number that belongs to the patient (or the guardian) and that they gave you. A wrong number
  sends the welcome text to a stranger.
- For a child, type the **guardian's** number. Every text about the child is read by the guardian.
- If you are not sure, press **Close** instead of **Register Patient**: nothing is saved and nothing is
  sent.

---

## 3. Correct a patient's details

> **Who does it:** the receptionist.
>
> **When:** when a patient tells you a detail has changed or was written wrongly, and to add an e-mail
> address (the registration sheet has no box for one).
>
> **The rule:** **Edit Profile** changes the patient's details. A name follows the same rule as at
> registration: it cannot be changed to another patient's name.

### Steps

1. Open the patient's record (section 1). The card on the right shows the name and ID, **Contact**,
   **Personal**, **Outstanding Balance** and **Payment Plans**. At its foot is **Edit Profile**.

   ![A patient's record](screenshots/ch02-10-patient-record-page.png)

2. Press **Edit Profile**. The sheet **Edit Patient** opens with every box filled in.
3. Change what is wrong. Type an address in **Email** to add one. Press **Save Changes**.

   ![Edit Patient](screenshots/ch02-11-edit-profile-sheet.png)

4. The screen says **Patient updated successfully** and the card on the right shows the new details at once.

   ![The profile after saving](screenshots/ch02-12-profile-saved.png)

### Check that it worked

- The screen says **Patient updated successfully**.
- The card shows what you typed (for example the e-mail address under **Contact**).

### Mistakes to avoid

- Do not change a phone number unless the patient asked you to: it is where the clinic's texts go.
- A name that another patient already has is refused with **A patient with the name "…" already
  exists.** and nothing is saved.
- If you press **Cancel** after typing, the sheet asks **Discard unsaved changes?** Choose **Keep
  editing** to go on or **Discard** to lose what you typed.

---

## 4. Keep a patient's papers: ID, insurance card, consent

> **Who does it:** the receptionist.
>
> **When:** when a patient hands you an ID, an insurance card or a signed paper that must be kept.
>
> **The rule:** papers are kept on the patient's record, in the **Documents** tab, in the clinic's private
> file storage (chapter 1, section 3). You can add a paper and look at it. **You cannot delete one**: the
> row's menu has no **Delete** for the front desk.

### Steps

1. Open the patient's record and press the **Documents** tab. The top card is **Upload Document**.
2. Drag the file onto the box, or click the box and choose the file (PDF, JPG, PNG, DOC or DOCX). Its name
   and size show.
3. Choose the **Category**: **Insurance Card**, **ID**, **Consent** or **Other**.
4. In **Notes (optional)** say what the paper is, for example *Ghana Card*. This becomes the title in the
   list. Press **Upload Document**.

   ![Upload Document, filled in](screenshots/ch02-13-documents-upload.png)

5. The screen says **Document uploaded**. The paper appears under **Documents** with its title, file name,
   **Type**, **Category**, **Uploaded** and **Size**. The chips **All**, **Documents**, **Photos** and
   **X-rays** above the list show one kind at a time.
6. To look at a paper, open the three dots at the end of its row and choose **View** (it opens beside the
   list, with its date, size and category and a **Download** button) or **Open in new tab**.

   ![The row menu: View and Open in new tab](screenshots/ch02-14-documents-row-menu.png)

### Check that it worked

- The screen says **Document uploaded** and the row shows the title you typed and the category you chose.
- **View** shows the paper itself.

### Mistakes to avoid

- Check the name at the top of the record before you upload: you cannot delete a paper put on the wrong
  patient. Tell an administrator.
- Choose the right **Category**, so the paper can be found again.
- Do not upload a blurred photo. Check it with **View**.

---

## 5. Book an appointment

> **Who does it:** the receptionist.
>
> **When:** when a patient asks for a visit, at the desk or by phone.
>
> **The rule:** a visit is for one patient, with one doctor, on one day and time, and lasts 30 minutes.
> A time that is already well in the past is refused, and a doctor cannot have two visits at the same
> time. The box **Requires estimate** sends the visit to the doctor first.

### Steps

1. In the menu choose **Scheduling**, then press the orange **New** button on the **Today's Appointments**
   panel on the right. The sheet **New Appointment** opens.
2. Fill it in:
   - **Patient**: press the box and type the name, then pick the patient. The ID shows beside the name.
     For a child, the guardian's number shows under the name: that is where the booking text goes.
   - **Doctor**: pick the doctor (for example **Dr. Mathias Elorm**).
   - **Date** and **Time**: they start as today and now. Change them.
   - **Appointment Type**: **Check-up**, **Consultation**, **Emergency**, **Follow-up** or **Treatment**
     (the types the administrator made, chapter 1 section 10).
   - **Notes (optional)**.
3. Two tick-boxes finish the sheet:
   - **Send SMS notification**: "Patient will receive a booking confirmation via SMS". It starts ticked.
   - **Requires estimate**: "Route doctor-first: consult → estimate → reception confirms & takes
     payment". Tick it when the doctor must examine the patient and price the work first, for example a
     new patient. Leave it empty when you will bill the visit yourself (section 8).

   ![New Appointment, filled in](screenshots/ch02-15-new-appointment-sheet.png)

4. Press **Schedule Appointment**. With **Send SMS notification** ticked, the screen says **Appointment
   scheduled. SMS sent.** With the box unticked, as in the picture, it says only **Appointment
   scheduled.** If the text is slow or fails, the screen says so after those words; the visit is booked
   all the same. The visit appears in the **Today's Appointments** list on the right, with the time and
   the status **Scheduled**.

   ![The visit in today's list](screenshots/ch02-16-appointment-scheduled.png)

**Two refusals.**

- A time that has already passed: the red sentence **That time has already passed. Choose a time from now
  on.** shows under the time and nothing is saved.

  ![A past time is refused](screenshots/ch02-17-past-time-refused.png)

- A time when the doctor already has a visit: the screen says **Doctor is unavailable during this time**
  and nothing is saved. Choose another time or another doctor. (A time the doctor has blocked is
  explained in section 20.)

  ![A clash is refused](screenshots/ch02-18-doctor-clash-refused.png)

### Check that it worked

- The message starts with **Appointment scheduled.**
- The visit shows in **Today's Appointments** (or on its day in the calendar) with the right doctor, time
  and status **Scheduled**.

### Mistakes to avoid

- Check the ID beside the patient's name: two patients can have names that look alike.
- Do not tick **Requires estimate** for a visit you will bill yourself, and do not forget it for a visit
  the doctor must price first. Without it the visit does not wait for the doctor's estimate.
- Do not book two patients with one doctor at the same time. The system refuses it.

---

## 6. The confirmation text and the patient's answer

> **Who does it:** the receptionist sends it; the patient answers.
>
> **When:** for a visit that is still to come, when you want the patient to say yes.
>
> **The rule:** **Send reminder** texts the patient a link. The patient opens it on a phone, with no
> sign-in, and presses **Confirm** or **Cancel**. **Every press of Send reminder makes a fresh link and
> the older link stops working.**

### Steps

1. In **Scheduling**, find the visit on the **Today's Appointments** list. The list shows one day: for a
   visit on another day, press that day in the small week strip under the list's title (**Mon 30** to **Sun
   6**, with **Previous week** and **Next week**), or click the visit in the calendar. Open the three dots on
   its card and choose **Send reminder**. The same menu has **Reschedule** and **Cancel appointment**.

   ![The three dots on a visit's card](screenshots/ch02-19-today-card-menu.png)

2. The box **Send appointment reminder?** shows **To** (who will get the text), **When**, and the
   **Message preview**: "Hi Akosua Boateng, reminder: appointment at Denel Dental on Wed, 25 Nov at 12:12
   pm with Dr. Mathias Elorm. Confirm or cancel:" and then a placeholder where the link goes. The real
   link is made at the moment you send, and a fresh one every time.

   ![The reminder, before it is sent](screenshots/ch02-20-send-reminder-preview.png)

3. Check the **To** line, then press **Send reminder** (or **Cancel** to stop). The screen says **Reminder
   sent**. This is a real text.
4. The patient opens the link on a phone. The page says "Hello Akosua!", names the doctor and the time,
   and offers **Confirm** and **Cancel**.

   ![The page the patient sees](screenshots/ch02-21-patient-link-page.png)

5. When the patient presses **Confirm** the page says "Thank you for confirming! We look forward to seeing
   you." On your list the status changes from **Scheduled** to **Confirmed**, in green. (Reload the page
   if it still says **Scheduled**.) If the patient presses **Cancel** instead, the visit becomes
   **Cancelled** at once and the page says "Appointment cancelled" and "We've marked your appointment as
   cancelled. Please call us to reschedule when ready." A patient who has already answered can change the
   answer: the page then says "You previously responded: Confirmed. Change your response below if
   needed."

   ![The card reads Confirmed](screenshots/ch02-22-card-confirmed.png)

6. **A patient who confirms by phone.** Click the visit's card to open **Appointment Details**, press the
   pencil **Edit**, open **Status**, choose **Confirmed** and press **Save Changes**. The list reads
   **Scheduled**, **Confirmed**, **Completed**, **Cancelled** and **Rescheduled**; **Confirmed** is offered
   only while the patient has not arrived. The screen says **Appointment updated successfully.** and the
   card reads **Confirmed**. This changes the status only: it does not record an answer on the patient's
   link. If you also change the time of a visit that is already **Confirmed**, it is saved as
   **Rescheduled**: the earlier yes does not count for the new time. If you change the time of a
   **Scheduled** visit and choose **Confirmed** in the same save, it is saved as **Confirmed** at the new
   time.

   ![Appointment Details, the pencil Edit form: the Status list open with Confirmed highlighted](screenshots/ch02-114-edit-status-list.png)

7. A link works only while the visit is still to come. It is finished once the patient has arrived, when
   the visit is cancelled, and after the visit's day has passed. Then the same link shows no name and only
   the day and time, and says "This appointment has already been finalized and can no longer be changed
   from this link." If you move the visit, the same link shows the new time.

   ![The link after the patient has arrived](screenshots/ch02-23-link-after-visit-began.png)

### Check that it worked

- The screen says **Reminder sent**.
- After the patient presses **Confirm**, the card reads **Confirmed**.
- After you record a phone confirmation, the screen says **Appointment updated successfully.** and the
  card reads **Confirmed**.

### Mistakes to avoid

- Press **Send reminder** once. Each press sends another real text and cancels the link the patient
  already has.
- Read the **To** line first: it shows who gets the text.
- **Send reminder** is for visits still to come. Once the patient is checked in, it is no longer offered.
- Choose **Confirmed** by hand only when the patient really said yes. Leave **Send SMS notification**
  unticked in that form unless the patient is to be texted the booking message again.

---

## 7. Change a booking: reschedule, cancel, no-show

> **Who does it:** the receptionist.
>
> **When:** a patient calls to move or cancel a visit, or does not come.
>
> **The rule:** **Reschedule** moves the visit and can text the patient the new time (the tick-box
> **Notify patient by SMS**). **Cancel appointment** frees the time and sends no text. **Mark no-show**
> is offered **only after the visit's time has passed**.

### Steps

1. Click the visit's card on the **Today's Appointments** list (for another day, press that day in the week
   strip first, or click the visit in the calendar). **Appointment Details** opens. Along the
   top are icons; point at one to read its name. For a visit that has not arrived they are: the pencil
   **Edit**, the green tick **Check in**, the paper plane **Send reminder**, the calendar with a clock
   **Reschedule**, and the red cross **Cancel appointment**.

   ![Appointment Details, before the patient arrives](screenshots/ch02-24-appointment-details-icons.png)

2. **To move a visit:** open the three dots on the visit's card on the **Today's Appointments** list and
   choose **Reschedule**. The box says "Pick a new date and time. Status will flip to rescheduled." Set
   **New date** and **New time**. **Notify patient by SMS** starts ticked and texts the patient the new
   time. Press **Save new time**.

   ![Reschedule appointment](screenshots/ch02-25-reschedule-dialog.png)

   The calendar-clock icon in **Appointment Details** opens this same **Reschedule appointment** box, above
   **Appointment Details**. When you save, the details behind it show the new time and the status
   **Rescheduled** at once, and the messages are the ones in step 3.

   ![Reschedule appointment, opened from the calendar-clock icon above Appointment Details](screenshots/ch02-115-reschedule-from-clock-icon.png)

   The pencil **Edit** is a different form. It also has **Date** and **Time**: change either one on a
   visit that is still **Scheduled** and, if you leave **Status** alone, the visit is saved as
   **Rescheduled**. There **Send SMS notification** starts unticked: tick it yourself if the patient is to
   be told. The screen says **Appointment rescheduled successfully.** (with the box ticked: **Appointment
   rescheduled and SMS notification sent.**)

3. The screen says **Rescheduled and patient notified by SMS**; with the box unticked it says
   **Appointment rescheduled**. If the text could not be sent, it says **Rescheduled, but SMS failed:** and
   the reason, and the visit is moved all the same. The card shows the new time and the status
   **Rescheduled**. If you moved the visit to another day, it leaves today's list and is on its new day (in
   the week strip and in the calendar). If the patient had confirmed, the card no longer says **Confirmed**: the patient's
   earlier yes does not count for the new time. The patient's old link shows the new time. To ask the
   patient again, press **Send reminder** (section 6), which sends a fresh link.

   ![The visit after it was moved](screenshots/ch02-26-card-rescheduled.png)

4. **To cancel:** open the three dots on the visit's card and choose **Cancel appointment**. The box asks
   "Cancel … appointment? The slot will be freed." Type a **Reason (optional)**, for example why the
   patient called. Press **Cancel Appointment** (or **Keep**). The screen says **Appointment cancelled**,
   the card leaves the list and no text is sent. The red cross in **Appointment Details** opens the same
   question, with the same **Reason (optional)** box, so you can press **Keep** from there too.

   ![Cancel appointment](screenshots/ch02-27-cancel-dialog.png)

5. **A patient who did not come:** while the visit's time is still to come, the three dots offer only
   **Reschedule**, **Send reminder** and **Cancel appointment**. Once the time has passed, **Mark no-show**
   is there too, between **Send reminder** and **Cancel appointment**.

   ![Mark no-show is offered once the time has passed](screenshots/ch02-28-menu-with-no-show.png)

6. Choose **Mark no-show**. The box says "Confirm that … did not attend their appointment." Add a **Note
   (optional)** and press **Confirm No-Show**. The screen says **Marked as no-show** and the card leaves
   the list. Once the time has passed, **Appointment Details** also has a flag icon, **Mark no-show**: its box
   is shorter (**Last response from patient** and **Confirm**) and does the same.

   ![Mark as No-Show](screenshots/ch02-29-no-show-dialog.png)

### Check that it worked

- After a move: the message (**Rescheduled and patient notified by SMS**, or **Appointment rescheduled** with
  the box unticked) and the status **Rescheduled** with the new time.
- After a cancellation: the message **Appointment cancelled**; the visit is no longer on the list.
- After a no-show: the message **Marked as no-show**; the visit is no longer on the list.

### Mistakes to avoid

- Leave **Notify patient by SMS** ticked when you move a visit, unless you have already told the patient.
  A patient who is not told may come at the old time. (In the pencil **Edit** form of **Appointment
  Details** the box is called **Send SMS notification** and starts unticked.)
- Do not cancel a visit that has only been moved. Use **Reschedule**.
- If you pressed the red cross in **Appointment Details** by mistake, press **Keep**: it asks the same
  question as the card.
- Do not look for **Mark no-show** before the time. It is not offered until the visit's time has passed.
- Cancelling sends no text. If the patient should know, tell them yourself.
- A fee already taken stays taken. If the visit was paid, the cancel question adds a line in amber: "… was paid
  for this visit. Cancelling does not return it: reverse the payment in Payments & Ledger, or ask an
  administrator for a refund." Reverse the payment (section 17) or ask an administrator.

---

## 8. The patient arrives: check in and take the fee

> **Who does it:** the receptionist.
>
> **When:** when a patient with a visit booked for today arrives. If the visit has **Requires estimate**
> ticked, use **No payment** (section 9): the doctor prices first and the fee is taken with the estimate.
>
> **The rule:** **Check In** moves the visit to **Checked In** and, in the same step, takes the consultation
> fee. The fee is an **invoice that is paid at once**: it is the clinic's income for the day, not "deposit
> credit" on the patient's account. The services come from the price list the administrator made (chapter
> 1, section 8); you cannot type a price of your own. The payment methods must add up to the total, tax
> included.

### Steps

1. On the **Today's Appointments** list, press the green **Check In** button on the patient's card. The
   sheet **Accept Payment** opens with three cards: **One-time payment**, **Payment plan** and **No
   payment**. (Section 9 explains the other two.)

   ![Accept Payment at check-in](screenshots/ch02-30-accept-payment-chooser.png)

2. Choose **One-time payment**. The sheet **One-time Payment** opens with the patient already filled in.
3. Under **Add service** pick **Consultation**. The list shows each service with its price. The line reads
   **GH₵100.00 × 1 = GH₵100.00**. Leave **Surcharge Type** and **Discount Type** on **None** unless a
   surcharge or a discount has been agreed.
4. Under **Payment Method** choose how the patient pays: **Bank Transfer**, **Card / POS**, **Cash** or
   **Mobile Money**. The amount beside it is the total.
5. **Send Payment Notification (SMS)** starts ticked and texts the patient that the payment was received.
6. Press **Record Payment**.

   ![One-time Payment at check-in](screenshots/ch02-31-one-time-payment-sheet.png)

7. The screen says **Payment recorded and patient checked in**. A **receipt window** opens by itself, as a
   small pop-up (the browser must allow pop-ups for the portal). Top to bottom it shows the clinic's name,
   phone and address from Clinic Info, the **Date** and time, the **Patient**, the **Appointment** (the
   visit's day and time, when the payment was taken for a visit), each service, then the **Subtotal**, the
   **Discount** and the **Surcharge** (only when one was given; a discount is printed with a minus), the
   **Taxes** and the **Total**, then **PAID**, the **Method** (or **Payment Methods**, one line each, when
   there are several), the **Balance** and the **Reference** (the invoice number). A second later the
   browser's own print box opens over it: press **Print** if the patient wants paper, or **Cancel** if
   not, then close the receipt window. The receipt ends with "Thank you!" and a small code to scan to rate
   the clinic.

   ![The receipt window](screenshots/ch02-32-receipt-window.png)

8. The card on the list now reads **Checked In** and has no **Check In** button.

**Paying with more than one method.** The check-in sheet takes the fee in **one** method, and its amount
is the total: you cannot change it. A payment in several methods (part cash, part mobile money) is taken
on the sheet you open from the Overview with **Accept payment** → **One-time payment**: after you pick
the patient and add the services, it has the button **Add payment method**. The same is possible when you
confirm an estimate (section 12). Give each method its own amount. The line beside the button says how
much is still missing or too much, for example "GH₵10.00 remaining" or "GH₵10.00 over", and "Fully
allocated" once the methods add up. **Record Payment** stays grey until they add up to the total, so a
payment that is short or over cannot be recorded. **Create invoice** on the **Activity** list uses the
same sheet but allows a part payment: the line then reads "GH₵30.00 will stay due on the invoice", and its
button greys only when the methods add up to more than the total.

![The methods must add up to the total](screenshots/ch02-33-split-methods-must-add-up.png)

### Check that it worked

- The screen says **Payment recorded and patient checked in** and the card reads **Checked In**.
- In the patient's record, **Ledger** tab → **Transactions**, the payment shows with the invoice number and
  **Paid**, and **Outstanding** has not gone up (it reads **GH₵0** for a patient who owes nothing else).

### Mistakes to avoid

- Press **Record Payment** once and wait for the message.
- Choose the method the money really came by. The day's cash and mobile-money totals are counted from it.
- Do not take a fee for a service the patient is not paying for. The sheet takes its prices from the price
  list; ask the administrator if a price is wrong.
- A payment recorded by mistake is not deleted. It is reversed (section 17).
- The sheet you open from the **Overview** (**Accept payment** → **One-time payment**) shows a yellow note when
  the patient already owes: "This patient already has 2 unpaid invoices (GH₵340.00 outstanding). This payment
  raises a new invoice for the services below. To pay one of the unpaid invoices instead, open the patient's
  Ledger and click it." That sheet makes a NEW invoice; to pay an old one, use the **Ledger** (section 16).
- If no receipt window opens, the browser has blocked pop-ups. Allow pop-ups for the portal, then print the
  receipt again from the patient's **Ledger** → **Transactions** (section 17).
- If you close a check-in sheet without finishing (**Cancel** or **Close**), press **Check In** again: it
  opens afresh after a cancel, a refusal or an error.

**Hand-off.** Reception's **Activity** list now shows the visit with "GH₵100.00 received at check-in" and
a **Create invoice** button for any further work that reception bills.

---

## 9. Check in another way: no payment, or a payment plan

> **Who does it:** the receptionist.
>
> **When:** when the patient arrives but no fee is taken now: the doctor will price the work first, the
> visit is covered by an earlier one, or the patient is coming to pay an installment.
>
> **The rule:** **No payment** needs a **reason of at least 3 characters**. The reason is written in the
> visit's notes with your name and the time. **Insurance** is not offered at the desk while the clinic keeps
> it hidden (chapter 1, section 18, and **Not in this chapter** at the end of this chapter).

### Steps

**For No payment**

1. Press **Check In** on the patient's card and choose **No payment** ("Check in without taking any money
   — capture a reason").
2. The box **Check in without payment** says "The appointment will move to Checked in and no payment record
   will be created. A short reason is required and gets appended to the appointment notes." Type the
   **Reason**. While it has fewer than 3 characters **Confirm check-in** stays grey.

   ![Check in without payment](screenshots/ch02-34-check-in-without-payment.png)

3. Press **Confirm check-in**. The screen says **Checked in (no payment recorded)**.
4. Click the visit's card to read **Appointment Details**. Under **Description** the check-in adds a line
   of its own, below any note that was already there. It reads, for example, "Checked in without payment:
   Doctor prices the work first; the fee is taken with the estimate (Sarah, 25 Nov 11:52)": your reason,
   then your first name, the day and the time. In the pencil **Edit** form the **Notes** box is a
   three-line box and keeps that line on its own.

   ![The note the check-in wrote](screenshots/ch02-35-details-no-payment-note.png)

**For a payment plan**

5. Press **Check In** and choose **Payment plan** ("Record an installment on a patient's plan"). The patient
   is already known at check-in, so the sheet does not ask which patient. For a patient who has a plan
   (plans are made in section 13), **Receive payment — Kwabena Boateng (plan)** opens at once, with the
   plan's open invoice listed (here INV-2026-00024, **Consultation GH₵100.00**). If the patient has more
   than one plan, it opens the newest; pay another one from the patient's **Ledger** → **Payment Plans**.
6. Type the amount, leave the method on **Cash** or choose another, and add the reference for a
   mobile-money or bank payment. **Text the patient a payment confirmation (SMS)** starts ticked. Press
   **Post payment**.

   ![Receive payment for a plan, at check-in](screenshots/ch02-36-plan-installment-sheet.png)

7. Two messages appear, **Posted 1 payment — total GH₵10.00** and **Checked in**: the installment is
   recorded first, and the check-in follows as a step of its own. No receipt opens on this route; if the
   patient wants paper, print it from the patient's **Ledger** → **Transactions** (section 17). The card
   now reads **Checked In**.

   A patient without a plan sees the sheet **Payment Plan Payment**, with the name already filled in and
   "This patient does not have an active payment plan." Press **Back** and choose another way. If the
   payment is recorded but the check-in itself fails, the box **Payment recorded — check-in failed**
   offers **Check in again** (it takes no second payment) and **Not now**.

   **Check In** opens afresh after any attempt that ended, whether you pressed **Cancel** or **Close**, or
   the sheet refused or failed (section 8). After **Not now**, the next press of **Check In** on that visit
   opens the payment sheet again, and it does not remember that the installment was already taken. Open
   the patient's **Ledger** → **Transactions** and look for the payment before you go on.

### Check that it worked

- After **No payment**: the message **Checked in (no payment recorded)**, the card reads **Checked In** and
  the visit's notes carry your reason.
- After **Payment plan**: the messages **Posted 1 payment — total …** and **Checked in**, and the card reads
  **Checked In**. The plan's invoice has the amount paid: its **Balance** under **Ledger** →
  **Invoices** is lower. On **Activity** the visit reads "GH₵10.00 received at check-in": that is the
  installment, not a fee for the visit.

### Mistakes to avoid

- Write the real reason ("doctor prices the work first", "follow-up covered by the earlier visit"). A reason
  such as "ok" tells nobody anything.
- **No payment** is not "free". The fee is still to be taken: with the doctor's estimate (section 12) or
  with **Create invoice** on the Activity list.
- After **Not now** on a failed plan check-in, look at the patient's **Ledger** → **Transactions** before
  you press **Check In** again: the installment may already be recorded, and the payment sheet does not
  know it.

**Hand-off.** After a **No payment** check-in on a doctor-first visit, you seat the patient (section 11);
the doctor then prices the work.

---

## 10. A walk-in with no booking

> **Who does it:** the receptionist.
>
> **When:** a patient arrives without an appointment.
>
> **The rule:** **Walk-in** books, checks in and bills in one step. It makes a visit for **now** (already
> **Checked In**), an invoice from the price list, and then asks for the payment, unless you tick
> **Requires estimate** (step 4). The patient must already have a record (section 2). The sheet itself has
> no text option.

### Steps

1. In **Scheduling**, press **Walk-in**, next to **New**. The sheet **New Walk-in** opens.
2. **Patient**: press the box, type the name and pick the patient. For someone with no record press **New
   patient**: the full registration sheet of section 2 opens on top, and registering sends the welcome text.
3. **Doctor**: pick the doctor who will see the patient.
4. **Requires estimate (doctor prices first)**: tick it when the doctor must price the work first ("Check
   in now; the doctor creates the estimate and reception confirms & takes payment"). Leave it empty to bill
   the visit yourself.

   If you tick it, the **Treatments** box goes away and the button reads **Check in for estimate**. The
   visit is checked in and goes to the doctor, and no invoice or payment is made now: the fee comes with
   the estimate (section 12). Steps 5 to 8 are for a walk-in you bill yourself.
5. **If you left it empty,** under **Treatments** pick each service from the price list (for example
   **Consultation · GH₵100.00**). Each line has its own box: **Visit's doctor**, **No doctor** or a named
   doctor. It says who is credited with the work for the doctor's commission. **It never changes what the
   patient pays**: the **Total** stays the same.
6. Add **Notes (optional)** and press **Record walk-in**.

   ![New Walk-in, filled in](screenshots/ch02-37-walk-in-sheet.png)

7. The screen says **Walk-in recorded.** The visit is on today's list, **Checked In**, and the sheet
   **Accept Payment** offers **Pay invoice INV-… GH₵100.00 due** and **Payment plan**. There is no **No
   payment** here, because the invoice has been made.

   ![Accept Payment after a walk-in](screenshots/ch02-38-walk-in-accept-payment.png)

8. Choose **Pay invoice**. The sheet **Receive payment (invoice)** opens with the walk-in's invoice listed.
   Choose the method; the amount is what is due. **Text the patient a payment confirmation (SMS)** starts
   ticked. Press **Post payment**. The screen says **Posted 1 payment — total GH₵100.00** and a **Payment
   Receipt** opens on the screen, with **Print** and **Close**.

   ![Receive payment (invoice)](screenshots/ch02-39-walk-in-pay-invoice.png)

### Check that it worked

- The message **Walk-in recorded.** and the visit on today's list as **Checked In**, with the doctor.
- After paying, the Activity list shows the visit with **Paid** and **View invoice**.

### Mistakes to avoid

- Do not use **New patient** for someone who already has a record: search first (section 1).
- The walk-in is for **now**: you cannot choose a time. Book a later visit with **New** (section 5).
- Do not use the line's doctor box to change a price. It cannot.

**Hand-off.** The visit is on **Activity** as **Checked In**. If you ticked **Requires estimate**, the doctor
sees it there and writes the estimate (section 12); otherwise seat the patient (section 11).

---

## 11. Seat the patient

> **Who does it:** the receptionist. Only the front desk seats a patient: the doctor's screen shows the
> status but has no button to change it.
>
> **When:** when the patient is checked in and the doctor is ready.
>
> **The rule:** **Seat patient** moves a **Checked In** visit to **In Chair**. It is offered only after
> check-in, and it asks no question.

### Steps

1. Click the patient's card on the **Today's Appointments** list. For a checked-in visit, **Appointment
   Details** has three icons: the pencil **Edit**, the chair **Seat patient** and the red cross **Cancel
   appointment**.

   ![The Seat patient icon](screenshots/ch02-40-seat-patient-icon.png)

2. Press **Seat patient**. The screen says **Patient seated** and the card reads **In Chair**.

   ![The card reads In Chair](screenshots/ch02-41-card-in-chair.png)

### Check that it worked

- The message **Patient seated** and the status **In Chair** on the card.
- The doctor's **Activity** list shows the patient as **In chair**.

### Mistakes to avoid

- Do not look for **Seat patient** on a visit that has not been checked in. Check in first (section 8 or 9).
- Seat the patient only when the doctor is ready: the doctor's list changes the moment you do.

**Hand-off.** The doctor's **Activity** list shows the patient as **In chair** (for a doctor-first visit
also **Needs estimate**); the estimate comes back to you in section 12.

---

## 12. Confirm the estimate and take the payment

> **Who does it:** the receptionist. The doctor makes the estimate; you confirm it.
>
> **When:** when the doctor's estimate is ready: the patient's row on **Activity** says **Estimate ready**.
>
> **The rule:** confirming **issues the invoice**: from that moment the patient owes it. You take the payment
> in the same step, or leave it to collect later. The prices are the doctor's: you cannot change them here.
> Nothing is texted to the patient unless the tick-box **Text the patient a payment confirmation (SMS)** is
> ticked.

### Steps

1. In the menu choose **Activity**. The patient's row shows **In chair**, **Estimate ready** and **Unpaid
   estimate**, the total (here GH₵350.00) and three buttons: **View estimate**, **Confirm & pay** and
   **Cancel Estimate**. **Cancel Visit** is on a row only where the visit can still be cancelled: a visit
   that is **Checked In** has it, a visit **In chair** does not.

   ![The visit's row on Activity, estimate ready](screenshots/ch02-42-activity-estimate-ready.png)

2. Press **View estimate** to read the estimate. It opens as a **Draft** invoice with each service and the
   total. The doctor's note is on the next sheet.
3. Press **Confirm & pay**. The sheet **Confirm estimate — Akosua Boateng** opens. Its first line says:
   "Issuing posts the GH₵350.00 to the patient's account. Unchecked items split into a new draft estimate."
   Read it from the top:
   - **Note from the doctor**: what the doctor wrote for you. It shows only when the doctor wrote one.
   - **Visits: Single visit** (or **Multiple visits**).
   - **Estimate Items**: each service with a tick-box, its quantity and price, and a box with a doctor's
     name.
   - **Invoice total**, then two cards: **Take payment now** and **Create a plan**.
   - **Payment methods**, and the tick-box **Text the patient a payment confirmation (SMS)**.

   ![Confirm estimate: the doctor's note, the services and the payment](screenshots/ch02-43-confirm-estimate-sheet.png)

4. **The doctor on each line.** The box under a service names the doctor who is credited with the work for
   the doctor's commission. It starts as the visit's doctor. Open it to choose **No doctor** or another
   doctor. **It never changes what the patient pays**: the **Invoice total** stays the same. It does move
   the commission, so change it only when the doctor or the administrator asks.
5. **Bill only part of the estimate.** Untick a service you do not want to bill now. The **Invoice total**
   follows, and the unticked service waits as a **new draft estimate**. It comes back on the same row, with
   its own **Confirm & pay**, once the first invoice has been paid. The sheet says it too, under the
   services: "The services you leave unticked stay with the doctor's estimate. They come back here as
   Confirm & pay once this invoice is paid."
6. **Collect later.** To issue the invoice without taking money, untick **Take payment now**. The card then
   says "Issue now, collect later — the invoice stays unpaid until a payment or a payment plan is recorded."
   The payment methods go away and the button reads **Confirm (issue)**. In the picture only the
   Consultation is ticked, so it is the only service billed now.

   ![Billing one service and collecting later](screenshots/ch02-44-confirm-split-collect-later.png)

   Press **Confirm (issue)**. The screen says **Estimate issued — collect later.** The row now reads
   **Invoiced** and **Unpaid estimate**, and offers **Collect Payment**. Section 16 takes that payment.

   ![The row after Confirm (issue): Collect Payment](screenshots/ch02-45-activity-collect-payment.png)

7. **Take the payment now.** Leave **Take payment now** ticked. Under **Payment methods** choose the
   **Method** (for example **Cash** or **Mobile Money**) and type the **Amount**. Type the **Reference** (the
   transaction number) for a mobile-money or bank payment. To pay in several methods press **Add method** and
   fill a second line. Every method becomes its own line on the receipt. **Wallet credit** is in the list
   only while the patient has credit; once you choose it on the first line, the sheet says "Wallet credit available:
   GH₵10.00".

   The sheet adds the lines up under **Total payment**. When they equal the invoice total it says nothing
   more. When you type less than the total it says, in amber, **This is a part payment: GH₵50.00 stays
   unpaid.** The payment is recorded, the invoice is issued part-paid and the rest stays owing. (**Remaining
   balance: GH₵…** shows only while no amount is typed.) When they add up to more it says **Overpayment
   (will become wallet credit)** and the amount over. In the picture the invoice is GH₵150.00 and the
   patient is giving GH₵100.00 in cash and GH₵80.00 by mobile money, so it says **Overpayment (will become
   wallet credit): GH₵30.00**. Check the amounts before you go on.

   ![Two payment methods on the Confirm estimate sheet](screenshots/ch02-46-confirm-two-methods.png)

   A part payment looks like this: the services come to GH₵100.00 and one method takes GH₵50.00.

   ![Confirm estimate: a part payment of GH₵50.00 on an invoice of GH₵100.00 says GH₵50.00 stays unpaid](screenshots/ch02-116-confirm-part-payment.png)

8. Press **Confirm & accept payment**. The screen says **Confirmed — payment recorded.** A receipt opens in
   its own window, like the one at check-in (section 8). Print it if the patient wants paper, then close it.
   It lists the services, the **Subtotal**, **Taxes** and **Total**, **PAID**, each method with its amount,
   the **Balance** and the **Reference**. In the picture the patient paid GH₵100.00 in cash and GH₵100.00
   by mobile money on an invoice of GH₵250.00, so GH₵50.00 is left. The row on **Activity** then reads
   **Partially paid** and offers **Collect Payment**. When the invoice is paid in full the row reads
   **Paid** instead and offers **View invoice** and **View Ledger**; for a visit still **In chair** it also
   offers **Mark completed** (section 15). The row stays on the list until the visit is completed.

   ![The receipt window: two methods and the balance](screenshots/ch02-47-receipt-two-methods.png)

   ![A paid visit still In chair on Activity: Paid, View invoice, View Ledger and Mark completed](screenshots/ch02-118-paid-visit-in-chair-row.png)

9. **Installments.** The card **Create a plan** (**Set up installment payments.**) turns the estimate into a
   payment plan. Section 13 shows it.
10. **An estimate you do not want to issue.** **Cancel Estimate** on the row asks first: "Cancel this
    estimate?" and "The doctor's estimate is withdrawn and the visit goes back to the doctor for a new
    one. Nothing is charged." Press **Cancel estimate** to go on, or **Keep** to stop. The screen says
    **Estimate cancelled — back to the doctor.** The visit goes back to **Needs estimate** and waits for
    the doctor. The button sits next to **Confirm & pay**: read the question before you go on.

    ![Cancel this estimate? with Keep and Cancel estimate](screenshots/ch02-117-cancel-estimate-question.png)

### Check that it worked

- The screen says **Confirmed — payment recorded.** or **Estimate issued — collect later.**
- The row on **Activity** reads **Paid** (it then offers **View invoice** and **View Ledger**, and **Mark
  completed** for a visit still **In chair**), **Partially paid** (money is still owed) or **Invoiced**
  (nothing is paid yet, and **Collect Payment** is there).
- In the patient's **Ledger** → **Transactions**, a payment in several methods shows as **one line** marked
  **Multi**, with its payment numbers and the invoice number.

### Mistakes to avoid

- Read **This is a part payment** and **Overpayment** before you press **Confirm & accept payment**. The
  sheet accepts a payment that is less or more than the total.
- A small stethoscope button, **Send to doctor for an estimate**, is on the row of a visit that has no invoice
  yet. It sends the visit to the doctor and asks nothing: press it only when the doctor is to price the work.
- Type each method's amount from what the patient really gave you, and the **Reference** for mobile money and
  bank payments.
- Do not untick a service by mistake. It leaves the invoice and waits as a new draft estimate.
- Do not use the doctor box to change a price. It cannot. Change it only when the doctor or the
  administrator asks: it moves the commission.
- Press **Confirm & accept payment** once and wait for the message.
- Leave **Text the patient a payment confirmation (SMS)** ticked for a real patient: it texts the patient
  that the payment was received. (In the pictures it is unticked.)

**Hand-off.** Once the estimate is confirmed, the doctor can create the treatment plan from it (chapter 3).

---

## 13. A payment plan

> **Who does it:** the receptionist.
>
> **When:** when a patient cannot pay a treatment at once and the clinic agrees to take it in parts.
>
> **The rule:** a plan **issues one invoice for the whole amount**, and the patient then pays it in parts. A
> **Fixed Schedule** plan has the same amount on regular dates. A **Flexible Installments** plan has no dates:
> the patient pays when able. **Notify patient by SMS** starts on: it sends the patient a summary of the plan,
> and for a child it goes to the guardian's phone.

### Steps

1. Open the patient's record, then the **Ledger** tab and the **Payment Plans** tab. Press **New plan**. A
   patient with no plan sees "No payment plans yet".
2. The sheet **New Payment Plan** says: "Add line items, then set a fixed installment schedule or a flexible
   total." Under **Plan Type** choose **Fixed Schedule** or **Flexible Installments**.
3. **Treatments.** Do this first: the plan total comes from the treatments, although their box sits lower
   on the sheet than the schedule. Press **Add treatment** and pick a service: the list shows each service
   with its price. Its **Unit price** and the **Doctor** fill in by themselves (the doctor linked to that
   service; the box can also read **— No doctor —**). Change the quantity if needed. A **Discount** has a
   type and a value, per line. **Subtotal** and **Plan total** follow. Press **Add treatment** again for
   more lines.
4. **Fixed Schedule** ("Fixed schedule with regular installments"):
   - Type the **Per installment (GHS)** amount. The sheet divides the **Plan total** by it and fills **No. of
     installments** for you (the box is grey: you cannot type in it). A plan total of GH₵250.00 with GH₵125
     per installment gives 2.
   - Choose the **Payment frequency** (it starts as **Monthly**).
   - Choose the **Start date**: the first installment is due on that day. For two monthly installments from
     25 Dec 2026 the plan ends on 25 Jan 2027.

   ![New Payment Plan: a fixed schedule](screenshots/ch02-48-new-plan-fixed.png)

5. **Flexible Installments** ("Flexible payments without fixed schedule"): there is no installment, no
   frequency and no start date. Type the **Total Amount** yourself ("Enter the total amount exactly as needed
   (e.g., 2000 for GHS 2,000.00)"): in the example it is the same as the **Plan total** of the treatment.

   ![New Payment Plan: flexible installments](screenshots/ch02-49-new-plan-flexible.png)

6. Add **Additional Notes (Optional)** if you wish. The switch **Notify patient by SMS** says "Sends a
   summary of the plan (total, installments, treatments) to the patient." It is on when the sheet opens; in
   the flexible plan above it is switched off. The text goes when you press **Create plan**, so check the
   amounts and dates first.
7. Press **Create plan**. The screen says **Payment plan created.** The plan is listed with its **Type**,
   **Status** (**Activated**), **Total**, **Per installment**, **Frequency** and **Progress**. The flexible
   plan shows a dash for the installment and the frequency.

   The invoice for the whole amount is under **Invoices**, and the patient's **Outstanding** goes up by that
   amount. The figures at the top of the page, the **Invoices** tab and the card on the right update by
   themselves.

   ![The patient's plans](screenshots/ch02-50-plans-list.png)

8. Click a plan to read it: its treatments, **TOTAL**, **/INSTALLMENT**, **INSTALLMENTS**, **FREQUENCY**,
   **START**, **END**, notes, and a bar saying "Paid GH₵0 of GH₵250" and "Remaining". The row's **More
   options** menu offers **View details**, **Receive payment**, **Pause plan** and **Cancel plan**. **Receive
   payment** opens the payment sheet for the plan's invoice (section 16).

   ![A plan's details](screenshots/ch02-51-plan-details.png)

9. **A plan from an estimate.** On the **Confirm estimate** sheet (section 12) press **Create a plan**. The
   same sheet opens with the estimate's services already on it, greyed. It says: "These lines come from the
   estimate and bill it exactly — the estimate becomes this plan's invoice, so it is charged once. To change
   the amount, issue a credit note against the estimate." You fill in **Per installment (GHS)**, **Payment
   frequency** and **Start date** as above.

   ![A plan made from an estimate](screenshots/ch02-52-plan-from-estimate.png)

### Check that it worked

- The screen says **Payment plan created.**
- The plan is in the list with the status **Activated**, and its invoice is under **Invoices** for the whole
  amount.
- The **Payment Plans** card on the right shows the plan, for example "Installments 0 of 2" and
  "Next due Dec 25, 2026".

### Mistakes to avoid

- A new plan has received **no money**. The patient owes the whole amount until installments are paid.
- Choose the **Start date** with the patient: the first installment is due on that day.
- Check the number of the guardian before you leave **Notify patient by SMS** on for a child (section 2).
- This chapter does not use **Pause plan** or **Cancel plan**. Ask an administrator before you press them.

**Hand-off.** The patient now pays each installment at your desk (sections 9 and 16). Pausing or
cancelling a plan is for an administrator to decide.

---

## 14. Send work to the lab

> **Who does it:** the receptionist. On the **Labs** page you see only the **Cases** tab: **Base Services** and
> **Vendors** are the administrator's (chapter 1, section 23).
>
> **When:** when the doctor sends work to a dental lab, for example a crown.
>
> **The rule:** a lab case orders the work **and bills the patient at once**: an invoice for the **Patient
> charge** is issued, unpaid, the moment you press **Create Case**. The charge starts at the price the
> administrator set for that lab service. **No text goes to the patient** unless you tick **Send SMS
> notification to patient** on the case page: leave it unticked unless you mean it.

### Steps

1. In the menu choose **Labs**. The page **Lab Cases** lists each case with its **Case #**, **Patient**,
   **Service**, **Vendor**, **Due**, **Cost** and **Status**. Two boxes, **All statuses** and **All vendors**,
   narrow the list. Press **New Case**.
2. **Case Domain:** choose **Internal** ("Our patient pays") for a patient of the clinic. **External**
   ("Referring doctor pays") is for work a referring doctor pays for. This chapter walks only Internal.
3. **Patient:** type the name and pick the patient. **Assigned doctor:** pick the doctor. **Lab service:** pick
   the kind of work (in the practice copy, **Zirconia crown**). The labs that do it appear under **Choose lab
   vendor**, each with the lab's price and its days (for example **Accra Dental Lab**, **GHS 400.00 / 7d**).
   The small word **external** on a lab's row is that lab's own type; it is not the **Case Domain** you
   chose. Pick one.
4. Then the rest of the form appears:
   - **Units (per case)**: one unit, **Unit 1**, at the lab's price. Press **Add unit** for another part.
   - **Lab cost (what we owe)**: what the lab charges the clinic. It is not what the patient pays.
   - **Patient charge (GHS)**: what the patient is billed. It starts at the price the administrator set on the
     lab's page, and the form says so: "Starts at the price to patient set on the vendor's page (GH₵900.00 a
     unit). Change it to charge something else." Leave it as it is unless the doctor and the patient agreed
     another price.
   - **Expected return**: set from the lab's days (here 2 Dec 2026). You can change it.
   - **Notes**.

   ![New Lab Case](screenshots/ch02-53-new-lab-case.png)

5. Press **Create Case**. The screen says **Lab case created**. The case is at the top of the list with the
   status **Ordered**. In the patient's **Ledger** there is a new invoice for the **Patient charge**, for
   example "Zirconia crown (Lab case LC-000002)", and the **Outstanding** figure has gone up.

   ![The case in the list](screenshots/ch02-54-lab-case-list.png)

6. Click the case to open it. The page shows the patient, the vendor and the expected return, and **Update
   progress**: six steps, **Ordered**, **Dispatched**, **In Progress**, **Shipped**, **Ready** and
   **Inserted**, and under **Other status actions** the buttons **Delayed** and **Cancelled**. **Case notes**
   are for the clinic. At **Ordered** the page says "Patient SMS notifications are not supported for this
   status."

   ![A lab case page](screenshots/ch02-55-lab-case-page.png)

7. When the lab or the doctor tells you the work has moved on, press the step (for example step 2,
   **Dispatched**), then **Save updates**. The screen says **Submitted successfully**. The old step shows
   **Completed**, the new one shows **Active**, and **Status history** lists the change and who made it. The
   box **Send SMS notification to patient** (with **Preview template** beside it) is there for the steps
   that can send a text; at **Ordered** the page says "Patient SMS notifications are not supported for this
   status." instead. It starts **unticked**. Tick it only when the patient should be told: it texts them.

   ![The case after saving a step, with its status history](screenshots/ch02-56-lab-case-history.png)

### Check that it worked

- The screen says **Lab case created** and the case is in the list with the right patient and lab.
- The patient's **Ledger** has the new invoice.
- After a step is saved, **Status history** has a new row with your name.

### Mistakes to avoid

- Check the patient and the doctor before you press **Create Case**: the invoice goes to that patient at
  once.
- Do not tick **Send SMS notification to patient** out of habit.
- Do not change the **Patient charge** to the lab's cost. The patient's price and the lab's price are two
  different figures.
- **Cancelled** does not cancel the patient's invoice; ask an administrator for a credit note.

**Hand-off.** Paying the lab is not your job. The administrator, or whoever closes the day, pays it from
**Lab bills to pay** on the daily report (chapter 1, section 26).

---

## 15. Complete the visit

> **Who does it:** the receptionist. Only the front desk completes a visit.
>
> **When:** at the end of the visit, once the doctor has finished with the patient.
>
> **The rule:** **Mark completed** asks first and **cannot be undone**. The visit moves to **Done** and you can
> no longer change it. Complete the day's visits **the same day**. The next day you can still close a visit
> out, but nothing else. After that, only an administrator can change it.

### Steps

1. In **Scheduling**, click the patient's card on **Today's Appointments**. For a visit in the chair,
   **Appointment Details** shows two icons: the pencil **Edit** and the green tick **Mark completed**. Point
   at an icon to read its name.

   ![Appointment Details of a visit in the chair](screenshots/ch02-57-details-mark-completed.png)

2. Press **Mark completed**. A box asks: "Mark this visit as completed? It moves to Done and cannot be
   reopened." Press **Mark completed** to go on, or **Keep open** to stop.

   ![The question before a visit is completed](screenshots/ch02-58-mark-completed-asks.png)

3. The screen says **Appointment completed**. The visit moves under **Done**. On **Activity** the heading
   reads **Done (4)** and the line above the list counts the visits ("0 visits · 4 done"). A done row keeps
   the buttons for money that is still to do: **View invoice**, **Collect Payment** while money is owed,
   **Create invoice**, **View Ledger**.

   ![Activity after the visits are completed](screenshots/ch02-59-activity-done.png)

4. **From the Activity list.** Once its invoice is paid, a visit that is still **In chair** stays on
   **Activity** among the visits to do: it does not move to **Done** by itself. Its row reads **Paid** and
   offers **View invoice**, **View Ledger** and **Mark completed**. **Mark completed** asks the same
   question as **Appointment Details**: "Mark this visit as completed? It moves to Done and cannot be
   reopened." Press **Mark completed** to go on, or **Keep open** to stop. The screen says **Appointment
   completed**. Only a paid visit has the button on its row; for any other, use steps 1 and 2. The arrows
   beside the date at the top of **Activity** open another day. On yesterday's list the button is there
   too, with no reason to type, and a paid visit that is only **Checked In** is offered it as well. For an
   earlier day there is no button. (An administrator who completes a visit of a past day is asked first for
   a reason, in the box **Reason for changing this past appointment**.)

   ![The question before a visit is completed from the Activity list](screenshots/ch02-119-activity-mark-completed-asks.png)

5. A completed visit opens **read-only**: its details show only **Close**, with no **Edit** and no **Mark
   completed**. It cannot be changed from the front desk.
6. **A visit from yesterday.** Open it from the calendar. A yellow line says: "This was yesterday's
   appointment. You can still close it out; any other change is the admin's." The green tick **Mark
   completed** is still there. The visit in the picture was only **Checked In**, not in the chair.

   ![Yesterday's visit can still be closed](screenshots/ch02-60-yesterday-visit.png)

7. **A visit from an earlier day.** It opens read-only, with the line "This appointment has passed. Details are
   read-only." and only **Close**. Ask an administrator to close it.

   ![An older visit is read-only](screenshots/ch02-61-older-visit-read-only.png)

### Check that it worked

- The screen says **Appointment completed**.
- The visit is under **Done** on **Activity** and in the **Today's Appointments** list.
- Its details show only **Close**.

### Mistakes to avoid

- Do not press **Mark completed** by mistake: the visit cannot be reopened. Press **Keep open** if you are
  not sure.
- Do not leave visits in the chair or checked in overnight. The next day you can still close one out;
  after that only an administrator can.
- Completing a visit does not take the payment. Take it first, or use **Collect Payment** afterwards.
- **Create invoice** on a visit that had money received at check-in is for extra services only. Do not use
  it to bill the consultation fee again. The sheet says it too: "GH₵100.00 was already received for this
  visit at check-in. Add only the services that payment did not cover; otherwise the patient is charged
  for them twice."

**Hand-off.** If money is still owed, the visit's row keeps **Collect Payment** for you (section 16).

---

## 16. Collect the balance

> **Who does it:** the receptionist.
>
> **When:** when a patient pays an invoice that is still open: after **Issue now, collect later** (section 12),
> after a lab case (section 14), or whenever the patient comes to pay what they owe.
>
> **The rule:** each **payment source** becomes **its own line with a receipt**. The money is applied to the
> open invoices **oldest first**, and it cannot be **more than the invoice's balance**: a leftover is refused.
> Extra money goes in as credit with **Top up** (section 17). Ticked, **Text the patient a payment
> confirmation (SMS)** texts the patient once for the whole payment.

### Steps

1. Open the patient's record, the **Ledger** tab and the **Invoices** tab. It lists the invoices that are still
   open, with their **Status**, **Due date**, **Amount** and **Balance**. An invoice paid in full leaves the
   list. Above it, **Outstanding** is what the patient owes and **Wallet** is the patient's credit.
2. Click the invoice's row. (Its **More options** menu only offers **View invoice** and **Print invoice**.) The
   sheet **Receive payment (invoice)** opens. It says: "Receive a payment against one or more open invoices.
   The source amount is auto-allocated to the invoices in order; reduce the source or add another invoice if
   there's a leftover. Wallet top-ups are handled separately from the Wallet card."

   From **Activity**, the button **Collect Payment** on the visit's row opens the same sheet for that
   visit's invoice.
3. **Payment sources.** Each way the patient pays is one source. Press **Add source** for another. For each
   one choose the method (**Bank Transfer**, **Card / POS**, **Cash** or **Mobile Money**, and **Wallet
   credit** while the patient holds credit), type the amount, and type a reference for a mobile-money or
   bank payment. **Wallet credit** is the patient's own credit; with none, it is not in the list. When the
   patient has some, the sheet says "Wallet credit available: GH₵10.00." and the source shows how much
   credit remains.
4. **Payment date.** It starts as today. Leave it as today unless the money was taken on an earlier day. A
   payment dated earlier is counted in the daily report on that date, and it shows on the patient's
   statement on the day you entered it.
5. **Invoices being paid.** The invoice shows its **Current balance** and what it will be **After this
   payment**. If the patient has other open invoices, **Add invoice** pays them in the same go, oldest first.
   The totals show **Total payment**, **From wallet credit**, **Outstanding after this payment** and **Patient
   total outstanding**.
6. Two tick-boxes finish the sheet. **Print total outstanding balance (separate from the payment receipt)**
   starts unticked: it makes a balance slip for the patient (the picture shows it ticked, to make the slip in step 9). **Text the patient a payment confirmation
   (SMS)** starts ticked.

   ![Receive payment: three sources for one invoice](screenshots/ch02-62-receive-payment-sources.png)

7. **Too much money.** If the sources add up to more than the invoice, the sheet says "Sources exceed invoice
   balance by GH₵10.00 — reduce source or add another invoice" and **Post payment** stays grey.
8. Press **Post payment**. (The button counts the sources: **Post 3 payments**.) For one source the screen
   says **Posted 1 payment — total GH₵50.00**. A **Payment Receipt** opens on the screen. It lists the
   service, then the invoice's own figures: the **Subtotal**, the **Discount** and the **Surcharge** (only
   when there are any), the **Taxes** and the **Total**. Below them come **PAID**, **Payment Methods** with
   each source's amount, the **Balance** and, as **Reference**, the invoice number. Press **Print** if the
   patient wants paper, then **Close**.

   ![The receipt for a payment in three sources](screenshots/ch02-63-payment-receipt.png)

9. If you ticked **Print total outstanding balance**, a second small window opens with the balance slip. It
   lists the invoices still owed, as they stood before today's payment, then **Paid now** and **Balance due**.

   ![The balance slip](screenshots/ch02-64-balance-slip.png)

### Check that it worked

- The screen says **Posted … payment — total …** and the receipt shows the **Balance** you expect.
- In the **Ledger**, **Transactions** shows the payment: a payment in several sources is **one line** marked
  **Multi**, with its payment numbers.
- **Outstanding** is lower. An invoice paid in full has left the **Invoices** list. If you used credit, the
  **Wallet** card is lower (here it fell from GH₵10 to GH₵0). These change by themselves.

### Mistakes to avoid

- Choose the method the money really came by. The day's cash and mobile-money totals are counted from it.
- Do not type more than the balance. To put extra money on the account, use **Top up** (section 17).
- Press **Post payment** once and wait for the message.
- Leave **Text the patient a payment confirmation (SMS)** ticked for a real patient. It sends one text for the
  whole payment, however many sources you used.

**Hand-off.** The payment counts in the day's money at once; it is checked against the till when the
daily report is submitted (section 25).

---

## 17. Receipts, statements, reversals and refunds

> **Who does it:** the receptionist.
>
> **When:** when a patient asks for a copy of a receipt or a statement, when a payment was recorded by
> mistake, or when a patient wants unused credit back.
>
> **The rule:** nothing is deleted. A payment recorded by mistake is **reversed**, with a written reason.
> Unused credit is paid back with a **refund**. Both move money: do each once and wait for the message.
> **Who may do what, as the screens show it to a receptionist:** you can view and print receipts, generate and
> download statements, top up a wallet, reverse a payment and pay a deposit refund. The screen asks for no
> second person's approval, so the check is yours. You do not see **Credit notes & voids**: those are the
> administrator's.

### Steps

1. **A receipt again.** In the patient's **Ledger**, open the **Transactions** tab. Each row has a **More
   options** menu with **View receipt** (shows the receipt) and **Print receipt** (shows the same receipt and
   starts the browser's print). The date line is the payment's own: a receipt opened later still reads the
   time the payment was taken, for example "Date: 25 Nov 2026, 12:26". The **Balance** on a copy is what the invoice owes today, so it can differ from the paper printed at the time. A payment taken for a visit, with
   **Collect Payment** on the visit's row or when you confirm the estimate (section 12), also has an
   **Appointment:** line. A payment taken from the patient's **Ledger** → **Invoices** (section 16) has none.
2. **Reverse a payment recorded by mistake.** In the menu choose **Finance**. The small menu beside it has
   **Payments & Ledger**, **Credit Payouts**, **Expenses** and **Petty Cash**. On **Payments & Ledger**, tab
   **One-time Payments**, every payment has its own row. A payment taken in several methods has one row for
   each method there, although the patient's **Transactions** show it as one **Multi** line: if it was
   recorded wrongly, each of its rows needs its own reversal. Open the row's **Open menu**: it offers
   **Print Receipt**, **View Receipt** and, in red, **Reverse payment…**

   ![A payment's menu on Payments & Ledger](screenshots/ch02-65-payments-row-menu.png)

3. Choose **Reverse payment…** The box **Reverse payment — PMT-…** says: "The payment is cancelled,
   undoing GH₵100.00. If it paid an invoice, the invoice goes back to what the patient still owes. A
   payment made from the patient's credit gives that credit back; any other payment also takes back the
   credit it created. This cannot be undone. If the invoice itself was a mistake, ask an administrator to
   cancel it." Type the **Reason** (for example "Recorded against the wrong patient"). The red button
   **Reverse payment** becomes active. Press it once.

   ![Reverse payment: the box and its reason](screenshots/ch02-66-reverse-payment.png)

4. The screen says **Payment reversed**. The row now reads **reversed**. The invoice is owed again, and the
   payment no longer shows in the patient's **Transactions**. To put it right, record the payment again
   (section 16).

   ![The payment now reads reversed](screenshots/ch02-67-payment-reversed.png)

5. **A deposit.** In the patient's **Ledger**, press the **Wallet** card, then **Top up**. The box says: "Add
   credit to the patient's wallet. The amount is recorded as a payment with no invoice allocation and shows up
   in the transactions list with its own receipt." Choose the **Method**, type the **Amount (GHS)**, check the
   **Payment date**, add a **Reference (optional)** and press **Top up GH₵10.00**. The screen says **Wallet
   topped up by GH₵10.00**, a receipt opens that names the service once (**Service: Wallet top-up**) and
   the **Wallet** card shows the credit. No text is sent.

   ![Top up wallet](screenshots/ch02-68-wallet-top-up.png)

6. **Refund unused credit.** In the menu choose **Finance**, then **Credit Payouts**. The page is called
   **Refunds & Reversals**. Under the title it says: "Two ways to give money back or undo a charge:
   Deposit refunds and Payment reversals. Pick the one that matches the situation." You see two tabs,
   **Deposit refunds** and **Payment reversals**. **Deposit refunds** says: "Patients with credit that can
   be refunded. A refund pays the money back to the patient and lowers their wallet by the same amount." It
   lists each patient's **Refundable credit**. Press **Refund** on the patient's row. The box **Refund
   patient — …** shows the **Available patient credit**. Type the **Amount**, choose the **Method**, set the
   **Payment date**, add a **Reference** and **Notes**, and press **Post refund**. If the box says to issue a
   credit note first, ask an administrator: you do not have that tool.

   ![Refunds & Reversals: Deposit refunds, with the sentence that names the two ways](screenshots/ch02-120-refunds-page.png)

   ![Refund patient](screenshots/ch02-69-refund-dialog.png)

7. The screen says **Refunded — payment PMT-…** (just **Refunded** when no payment number comes back). The
   patient leaves the list and the wallet is lower. The money leaves the till: hand it over only after that
   message.
8. **A statement.** In the patient's record, open the **Statements** tab and press **Generate New**. The box
   **Generate Statement** says "Pick a date range — the statement will include all ledger activity within it."
   **From** starts as the first day of the month and **To** as today. Press **Generate**. The statement is in
   the list with its date, its range, who made it, its size and **Download**.

   ![The statements list](screenshots/ch02-70-statements-list.png)

9. **Download** opens the statement as a PDF in a new browser tab, titled "Statement — " with the patient's
   name and the dates, for example "Statement — Akosua Boateng, 2026-11-01 to 2026-11-25". The link works
   only for a short time. Read it from the top. **Amount due now** is what the patient owes today and
   **Credit on account** is the credit the patient holds. Under them is a line that explains the signs:
   amounts with a **+** add to what the patient owes, amounts with a **−** reduce it. Then comes the
   **Opening balance** and one line for every money movement: an **Invoice** adds, a **Payment received**
   reduces, **Payment reversed** and **Refund** add again. A payment made from the patient's credit shows
   as **Credit applied** with no amount, because the money was counted when the credit came in.

   ![A statement: amount due, credit and the lines](screenshots/ch02-71-statement-top.png)

10. At the end are the totals: **Charges**, **Payments received**, **Payments reversed**, **Refunds** and
    **Credit notes**, then the **Closing balance**. It adds up: opening balance, plus charges, minus payments
    received, plus payments reversed, plus refunds, minus credit notes. In the picture:
    0 + 1,250.00 − 370.00 + 10.00 + 10.00 − 0.00 = GHS 900.00, which is the **Amount due now**. The totals
    always stay together on one page: a page break never splits them.

    ![The statement's totals](screenshots/ch02-72-statement-totals.png)

### Check that it worked

- **Reversal:** the message, the word **reversed** on the row, and the invoice owed again.
- **Top up:** the message and the **Wallet** card. **Refund:** the message, and the patient has left the
  **Deposit refunds** list.
- After a reversal, a top-up or a refund, the figures at the top of the **Ledger**, its tabs and the card
  on the right change by themselves.
- **Statement:** for a patient who holds no credit, the **Closing balance** is the same as the **Amount due
  now**.

### Mistakes to avoid

- Reverse only a payment recorded by mistake, such as the wrong patient or the wrong amount. To give money
  back, refund unused credit. To reduce an invoice, ask an administrator for a credit note.
- Write the real reason. It is the only explanation anyone will have later.
- A refund is real money out of the till. Count it out after the message, not before.
- Press **Reverse payment**, **Top up GH₵…** and **Post refund** once, and wait for the message.
- Check the name at the top of a statement before you give it to the patient.

**Hand-off.** An invoice that has to be reduced or cancelled goes to an administrator, who makes the
credit note or the void.

---

## 18. The follow-up, reminders and the payment reminder

> **Who does it:** the receptionist.
>
> **When:** when the doctor wants the patient back, when a patient should be reminded of a visit, and when a
> patient is behind on a payment plan.
>
> **The rule:** a follow-up is an ordinary booking with the type **Follow-up**. Three things here **send real
> texts**: the tick-box **Send SMS notification** on a booking, a reminder you schedule (it goes out by
> itself at its time) and the button **Remind** for a late payment. **Remind** works **once in 24 hours**
> for the same phone number. It is for a payment plan whose installment date has passed: other unpaid
> invoices are found under **Outstanding Invoices** (section 24).

### Steps

1. **The follow-up.** In **Scheduling** press **New** and fill the sheet as in section 5: **Patient**,
   **Doctor**, **Date** and **Time**, and for **Appointment Type** choose **Follow-up**. Use **Notes** for what
   the doctor wants checked. Leave **Send SMS notification** ticked for a real patient, so that the patient
   gets the booking text. Press **Schedule Appointment**. The screen says **Appointment scheduled. SMS
   sent.** The picture was taken on a practice copy with the box unticked, so its message says only
   **Appointment scheduled.** and its date is today. You choose the day the doctor asked for.

   ![A follow-up booking](screenshots/ch02-73-follow-up-sheet.png)

2. **A reminder at a time you choose.** In **Scheduling** press **Scheduled Reminders**, at the top right. The
   page **Reminders & Activities** has the button **Schedule Reminder**. The sheet **Schedule a Reminder**
   asks for the **Patient**, the **Message Template** and **Send At**.
   - Only three texts are offered, the ones a reminder can fill: **Appointment — Reminder**, **Appointment —
     Scheduled/Updated** and **CRM automation — appointment reminder**.
   - Once you choose one, the sheet shows **Next appointment: Wed, 25 Nov at 12:58 pm** and the exact text,
     with the patient's name and the visit's day and time.
   - **Send At** says: "Reminders go out at the first quarter-hour (:00, :15, :30, :45) at or after this
     time, so up to 15 minutes late, never early."

   ![Schedule a Reminder](screenshots/ch02-74-schedule-reminder.png)

3. A reminder that names the appointment needs the patient to have one coming. If there is none, the sheet
   says in red: "Kwabena Boateng has no upcoming appointment, so a reminder that mentions one cannot be
   scheduled. Book the visit first, or choose another text." and **Schedule Reminder** stays grey. For a child
   the text is written to the guardian and says who it is about ("… your dental appointment for Kwabena …").

   ![A reminder cannot be scheduled for a patient with no visit coming](screenshots/ch02-75-reminder-no-visit.png)

4. Press **Schedule Reminder**. The screen says **Reminder scheduled**. The **Scheduled messages** tab lists
   it as **Pending**, with the buttons **Send** and **Delete** (a red bin). The reminder goes out by itself at
   its time. Do not press **Send** unless you want the text to go now. **Delete** removes the reminder at once
   and asks nothing.

   ![The reminder in Scheduled messages](screenshots/ch02-76-scheduled-messages.png)

5. **The payment reminder.** On **Overview**, the card **Activities** has the filter **Overdue**. It lists
   patients whose payment-plan installment date has passed: the name, the amount ("GH₵200.00 expected") and
   a button **Remind**. It does not list other unpaid invoices: look for those under **Outstanding
   Invoices** on **Payments & Ledger** (section 24). Press **Remind**. The box **Send payment reminder?**
   names who will get the text, says "You won't be able to resend for 24 hours." and shows the exact
   text. For a child the box names the guardian and the child: "The following SMS will be sent to Abena
   Mensimah (guardian of Kojo). You won't be able to resend for 24 hours." The text goes to the guardian's
   phone, greets the guardian and names the child: "Dear Abena Mensimah, this is a gentle reminder about
   your outstanding payment of GHS 200.00 for Kojo. …" A guardian with no name on file reads
   "Parent/Guardian (guardian of Kojo)".

   ![Send payment reminder?](screenshots/ch02-77-payment-reminder-asks.png)

6. Press **Send SMS**. This is a real text. The screen says **Reminder sent**. For a moment the button may
   change to a green **Done**. After you reload the page the **Remind** button is grey, with a bell and the
   hours since the text ("0h ago"). It stays grey for 24 hours: you cannot send a second reminder to that
   number.

   ![The reminder button after the text went](screenshots/ch02-78-payment-reminder-cooldown.png)

### Check that it worked

- **Follow-up:** the message **Appointment scheduled. SMS sent.** and the visit on its day.
- **Reminder:** the message **Reminder scheduled** and a **Pending** row in **Scheduled messages**.
- **Payment reminder:** the message **Reminder sent** and the grey button with the hours since.

### Mistakes to avoid

- Press **Remind** once. The text cannot be unsent, and the button will not work again for 24 hours.
- Read the name and the amount in the box before you press **Send SMS**.
- Schedule a reminder only for a visit that exists. Delete a reminder you no longer need before its time.
- Do not press **Send** on a scheduled reminder out of curiosity: it is a real text.

**Hand-off.** The doctor tells you the day the patient should come back. Nothing on the doctor's screens
books the follow-up or reminds the patient, so you do both.

---

## 19. Your Overview and the Activities list

> **Who does it:** the receptionist.
>
> **When:** first thing in the morning, and whenever you want to see what needs doing.
>
> **The rule:** the Overview is a summary: each card points to the screen where the work is done.
> The two money cards stay hidden until you press the eye button. The amount on a late-payment row
> and the Recent Reports totals always show. A figure the page cannot read says **Not available to
> you**; it never shows a 0 in its place. The yellow **Appointment in ~30 min** notice is for the
> **receptionist** only.

### Steps

1. In the menu choose **Overview**. The page says **Welcome back, Sarah** (your own first name) and
   has four cards:
   - **Total Patients**, with the words **Active patients**: the patients in your **Patient Records**
     list;
   - **Today's Expenses** and **Today's Payments**: money, shown as dots (••••) until you press the
     eye button;
   - **Today's Appointments**: two numbers, for example **4 / 4**: the patients who have arrived,
     then the visits booked for today. The small line under the numbers reads **arrived / booked**.

   ![The receptionist's Overview](screenshots/ch02-79-overview-cards.png)

2. **The eye button** is the round button in the welcome card (**Show money amounts**). Pressed, it
   shows the two money cards in short form, for example **GH₵0** and **GH₵1.2K** (K is a thousand),
   and reads **Hide money amounts**. Press it again to hide them when someone stands near the desk.
   It hides only **Today's Expenses** and **Today's Payments**. The amount on a late-payment row and
   the totals in **Recent Reports** always show.
3. **Not available to you.** When a card says this, the page could not read that figure for you:
   your role may not be allowed to read it, or the system did not answer. It never shows a 0 instead.
   Reload the page; if the words stay, tell the administrator.
4. Under the cards are four quick buttons. Each opens the sheet you know from another section:
   **Add Patient** (section 2), **Accept payment** (sections 8, 9 and 16), **Schedule appointment**
   (section 5) and **Submit daily report** (section 25).
5. The **Activities** card lists what needs a call, a text or a look. The red number is how many.
   **Pending** (the one you see first) shows what is still to do; **Completed** shows what has been
   done (section 20). Small pills under the title narrow the list by kind, for example **All (2)**,
   **Unconfirmed (1)** and **Overdue (1)**. Each row has a coloured tag, the patient's name (press it
   to open the record) and what is wanted:
   - **Overdue**: a payment is late. The row says the amount, for example "GH₵200.00 expected", and
     has the button **Remind** (section 18). After a text has gone the button turns grey and shows
     the hours since, such as "1h ago". It stays grey for 24 hours (the administrator can change this).
   - **Unconfirmed**: a visit **tomorrow** that the patient has not confirmed, with its day and time
     and the button **Send SMS**. The card lists tomorrow's visits only; a visit today is confirmed
     from Scheduling (section 6).
   - **Reminder**: a reminder given to you, with the button **Done** (section 20).

   The Scheduled Reminders page (section 20) describes the whole list as "recare due, patient
   reminders, birthdays, unconfirmed appointments, overdue payments", so you may also meet recare and
   birthday rows. A **Recare** row has a call icon and the button **Contacted**: press it after you have
   reached the patient and note how in the box (the message says **Marked as contacted**). A birthday row
   has only the call icon.
6. **Send SMS** on an Unconfirmed row texts the patient the confirmation link **at once, with no
   preview**; for a child the text goes to the guardian. The screen says **Confirmation SMS sent** and
   the row now shows **Sent** with the time, here "Sent 13:19", beside the button. This is a real text.

   ![The Sent marker beside the button](screenshots/ch02-80-activities-sent-marker.png)

7. Press **Send SMS** a second time and the page asks first: **Send the confirmation again?**
   "A confirmation was already sent at 13:19. Send it again?" Press **Cancel** unless the patient
   says the text never came. **Send again** sends another real text and makes a fresh link, and the
   older link stops working (section 6).

   ![The question before a second text](screenshots/ch02-81-send-confirmation-again-asks.png)

   For a visit today, use the three dots on the visit's card in Scheduling → **Send reminder**: it
   shows the text first (section 6). For a child its **To** line names the guardian, for example
   "Akosua Boateng (guardian of Kwabena)", with the guardian's number.
8. Below Activities are three more cards:
   - **Upcoming appointments**, "The next five visits, for every doctor": the patient, the day and
     time, "Dr. <name> · <visit type>" and the status. Press a row to open the patient's record. With
     nothing to show it says **No upcoming appointments.**
   - **Recent Reports**: the last daily reports, each with its date, who submitted it, the total
     received and the number of patients. Press one to read it; **View all** opens **Clinic
     Reports** (section 25).
   - **Low Stock Alert**, "Items that need restocking": each item with its quantity and its
     minimum. Press an item to open **Receive Stock** with that item filled in (section 22);
     **View all** opens the **Low stock** list.

   ![Upcoming appointments, Recent Reports and Low Stock Alert](screenshots/ch02-82-overview-lower-cards.png)

9. **The bell.** Thirty minutes before a visit starts, a yellow notice appears at the top of the
   screen: **Appointment in ~30 min — Kwabena Boateng**, then the time, the doctor and the visit
   type, and the button **Reviewed**.

   ![The notice thirty minutes before a visit](screenshots/ch02-83-bell-notice.png)

   - It stays until you press **Reviewed**. **Reviewed** only ends the notice: a sheet or a box you
     have open stays open.
   - It comes **once** for a visit while the page stays open. If you reload the page in the same
     browser tab, a notice you pressed **Reviewed** on stays quiet and one you did not review comes
     back. In a new tab, or after you sign in again, it rings again. When the visit's time has passed
     it no longer comes.
   - **It is for the receptionist only.** The owner's rule is that the front desk prepares for
     arrivals, so an administrator or a doctor does not get it.
   - The 30 minutes, and a ring tone that can play until you press **Reviewed**, are the
     administrator's settings (**Settings → Scheduling → Sound & Alerts**, chapter 1, section 10).
     Allow sound for the portal once in each browser.

### Check that it worked

- The Overview opens with your name and four cards.
- After **Send SMS**: the message **Confirmation SMS sent**, and **Sent** with the time beside the
  button.
- After **Reviewed** the notice goes away.

### Mistakes to avoid

- Press **Send SMS** once. Every text is real; a second press asks first, and **Send again** sends
  another.
- Read the name before you press **Send SMS**: the visit may be a child's, and the text goes to the
  guardian.
- Do not use the money cards as the till. They are rounded (**GH₵1.2K**); the daily report
  (section 25) has the exact figures.
- Press **Reviewed** only when you have really seen the notice: it ends the notice, and any ring
  tone, for that visit.

**Hand-off.** The patient opens the link on a phone and presses **Confirm**; the visit then reads
**Confirmed** (section 6).

---

## 20. Scheduled reminders and blocking a doctor's time

> **Who does it:** the receptionist.
>
> **When:** to see the clinic's outreach list in full, and when a doctor will not be there (a day
> off, training, surgery).
>
> **The rule:** a **blocked time** stops every booking for that doctor in that window: the booking
> sheet says so and will not save. A **scheduled reminder** goes out by itself at its time, and it
> is a real text. Section 18 shows how to schedule one.

### Steps for the reminders page

1. In **Scheduling** press **Scheduled Reminders** (top right). The page **Reminders & Activities**
   opens, with "Scheduling › Reminders & Campaigns" above it. Its first line says what it holds:
   "Today's outreach queue — recare due, patient reminders, birthdays, unconfirmed appointments,
   overdue payments — plus the messaging schedules powering automated SMS." The button **Schedule
   Reminder** is explained in section 18.
2. The tab **Activities** is the Overview's Activities card (section 19), for the whole clinic. The
   Overview shows the reminders given to you; this tab also shows reminders given to nobody, such as
   the ones the system makes for a lab case (section 14): "Lab case LC-000001: check completion +
   update patient" and "LC-000002 · Zirconia crown → Dispatched". The pills **Reminder (2)** and
   **Overdue (1)** narrow the list.

   ![Reminders & Activities: the Activities tab](screenshots/ch02-84-reminders-activities.png)

3. A **Reminder** row has the button **Done**. Press it when the job is done: the screen says
   **Reminder completed** and the row leaves **Pending**. Press **Completed** at the top right of
   the card and the row is there. Its first line names the person and the job, for example "Akosua
   Boateng — Lab case LC-000002: check completion + update patient"; the second line says what kind it was, who did
   it and when ("Reminder · Sarah Sackuah · less than a minute ago"). A row finished earlier may show
   only "Reminder" or "Recare" on its first line. The front desk has no **Undo** button: it is the
   administrator's. So press **Done** only when the job is really done, and ask an administrator if a
   reminder was closed by mistake.

   ![The Completed list](screenshots/ch02-85-activity-completed.png)

4. The tab **Scheduled messages** lists the reminders made with **Schedule Reminder**: **Patient**,
   **Type**, **Context** (which message it is), **Scheduled / Due** and **Status**. **Filter...** finds
   one by typing. A reminder that has gone says **Sent** in green and its **Send** button is grey.
   A reminder still waiting can be sent at once with **Send** or removed with the red bin
   **Delete** (section 18). Do not press **Send** unless you want the text to go now.

### Steps for a blocked time

1. In **Scheduling**, look at the panel on the right, **Today's Appointments**. It has three tabs:
   **Today**, **Requests** and **Blocked**. Press **Blocked**. It lists the blocked times to come;
   with none it says **No upcoming blocked periods.** and "Use **Block Time** above to mark a
   doctor's time unavailable." Press **Block Time**.
2. The sheet **Block Doctor Time** says "Prevent appointments from being scheduled during this
   period." Choose the **Doctor** and the **Date**. Then either tick **All day** (8:00 AM — 8:00 PM)
   or set the **Start time** and the **End time**. In **Reason (optional)** write why, for example
   *Vacation*, *Training* or *Surgery*. If visits are already booked in that window, the sheet lists them in
   red ("This block time overlaps 1 appointment:") and says "Blocking won't cancel these — they stay on the
   calendar. It only stops new bookings in this window." **Block Time** stays grey until you tick **Block
   anyway — I'll move these appointments myself**. Then press **Block Time**.

   ![Block Doctor Time, filled in](screenshots/ch02-86-block-time-sheet.png)

3. The screen says **Time blocked successfully.** The tab now reads **Blocked 1** and lists the
   doctor, the day and time and the reason. On the calendar the day shows a red chip with the
   doctor's name.

   ![The blocked time in the list and on the calendar](screenshots/ch02-87-blocked-tab-and-calendar.png)

4. Now try to book that doctor inside the blocked window (section 5). Use a practice patient and
   untick **Send SMS notification**: a time just outside the block would really be booked, and the
   patient would be texted. Under the time a red sentence appears, "Dr. Mathias Elorm is unavailable
   during this time — Guide example: training morning.", and **Schedule Appointment** stays grey.
   Nothing is saved. Choose another time or another doctor.

   ![A booking inside a blocked time is refused](screenshots/ch02-88-booking-refused-blocked-time.png)

5. To look at a block or take it away, press its row in the **Blocked** list. The box **Blocked
   Time** shows the doctor, the date, the time and the reason, with **Close** and **Remove Block**.
   **Remove Block** asks "Remove Blocked Time? This will permanently remove this blocked time slot
   from the calendar. This action cannot be undone." Press **Remove**. The screen says **Blocked time
   removed successfully** and the tab says **No upcoming blocked periods.** The box has no edit
   button: to change a block, remove it and make a new one.

### Check that it worked

- **Done:** the message **Reminder completed**, and the row has left **Pending** and is under
  **Completed**, named by its person and job.
- **Block:** the message **Time blocked successfully.**, a red chip on that day and the row under
  **Blocked**.
- **Booking test:** the red sentence names the doctor and the reason, and **Schedule Appointment**
  stays grey.
- **Removal:** the message **Blocked time removed successfully** and **No upcoming blocked periods.**

### Mistakes to avoid

- A block is for **one doctor**: the sheet takes one doctor at a time.
- Blocking a time does not cancel a visit that is already booked in it: the sheet lists such visits and
  makes you tick **Block anyway — I'll move these appointments myself**. Then move or cancel those visits
  yourself (section 7).
- Write a reason a colleague can understand: it shows in the booking sheet whenever someone is
  refused.
- **Remove Block** cannot be undone, and **Send** on a scheduled reminder texts a real person at
  once.
- Do not press **Done** on a reminder you have not done.

---

## 21. Orthodontic consent: filing a signed scan

> **Who does it:** the receptionist files the scan; the patient signs the paper.
>
> **When:** when an orthodontic patient has signed the consent paper and you have scanned it.
>
> **The rule:** the page lists the patients whose record carries the **Ortho** tag. It does not make
> the form: it says "The clinic's consent form is not set up yet." You file the **signed paper as a
> PDF of exactly 2 pages**, up to 10 MB. A scan with another number of pages is refused. **A scan that
> is filed is stored and opens again from the eye page. If it cannot be stored, the upload says so
> ("The scan could not be stored. Try again.") and the row is not marked Signed.** **The clinic keeps the
> signed paper in the patient's file after the scan is stored: the scan is a copy.**

### Steps

1. A patient is on this page only when the record carries the **Ortho** tag. Open the patient's
   record → **Edit Profile** → under **Tags** press **Ortho** → **Save Changes** (section 3).
2. In the menu choose **Ortho Consent**. The page **Ortho Consent Forms** lists each patient with
   the **Patient ID**, the **Patient Name**, the **Status** (**Unsigned**, **Signed** or **Signed, no scan**), **Uploaded
   At** and the **Actions**. The box **Search patients...** and the box **All Status** (**Signed** or
   **Unsigned**) narrow the list. **Uploaded At** shows a date only for a **Signed** form that has a
   stored scan; every other row shows "—". Read the **Status** to know whether a form is signed. **Signed,
   no scan** (in amber) means the form was marked signed before its scan was stored: see **Check before you
   rely on it** below.

   ![Ortho Consent Forms](screenshots/ch02-89-ortho-consent-list.png)

3. Scan the signed paper as one PDF of two pages.
4. In the patient's row press the upload arrow (**Upload consent form**). The box **Upload Consent
   Form** says "Upload the signed consent form for Akosua Boateng (FD-2611-ZU6N) as a PDF scan."
   Check the name and the ID. Press the file box **Signed consent form (PDF, 2 pages)** and choose
   the file: the box then says **File selected:** and its name. Type **Notes (Optional)**, for
   example what the paper is. Press **Upload**.
5. **A scan that is not two pages is refused.** A red message appears at the top, "Invalid PDF:
   Expected a scan of 2 pages, but found 3."; the box stays open and nothing is saved. Scan the paper
   again as two pages.

   ![A three-page scan is refused](screenshots/ch02-90-upload-three-pages-refused.png)

6. With a two-page PDF the screen shows "Processing consent form..." and "Saving consent form...",
   then the message **Consent form uploaded successfully**, and the box closes. The patient's row now
   reads **Signed** (in green) with the day under **Uploaded At**.

   ![The row reads Signed](screenshots/ch02-91-ortho-consent-signed.png)

7. A signed row with a stored scan has four icons: the eye (**View consent form page**), **Download
   PDF**, the upload arrow (**Upload consent form**, which replaces the scan with a new one) and a red
   bin (**Delete consent form**). A row that reads **Signed, no scan** has three icons, without **Download
   PDF**. The bin asks "Are you sure you want to delete the consent
   form for … ? This will mark the status as unsigned and remove the uploaded file." Press **Cancel**
   unless the scan was filed on the wrong patient.

**Check before you rely on it.** The eye opens the patient's **Ortho Consent Form** page. It shows
the patient, the status **Signed**, the day and time of the upload and your note. Under them the page
shows the scan itself: the button **View/Download Consent Form** and, below it, a **Consent Form
Preview**. A row that reads **Signed, no scan** shows that in amber. Its page has the heading **No scan is stored**,
no upload day and one button, **Upload Consent Form**: the form was marked signed before its scan was
stored. Press **Upload Consent Form** and file the scan again.

![The consent page of a signed form: the scan itself in the preview](screenshots/ch02-121-eye-page-stored-scan.png)

![A signed row with no stored scan: the page says No scan is stored](screenshots/ch02-122-eye-page-no-scan.png)

### Check that it worked

- The message **Consent form uploaded successfully**.
- The row reads **Signed**, with today's date under **Uploaded At**.
- Open the eye page: it shows the scan itself. If it says **No scan is stored** (or **No Consent Form
  Uploaded**), the scan did not go in: upload it again. The signed paper stays in the patient's file.

### Mistakes to avoid

- Read the name and the ID in the box before you press **Upload**: the scan goes on that patient.
- Scan the whole signed form as **two pages**. One page, or three, is refused.
- Do not delete a scan that is right. Delete only a scan filed on the wrong patient, and then file it
  on the right one.
- Keep the signed paper in the patient's file, even after the scan is stored.

---

## 22. The Store, Inventory and the Catalog

> **Who does it:** the receptionist sells from the Store and receives supplies. **Add Item** and
> **Add Product** are also on your screens: ask the administrator before you add a retail product
> (chapter 1, sections 22 and 27).
>
> **When:** when a patient buys a product, when supplies arrive, and when you look up what the clinic
> holds.
>
> **The rule:** stock is counted in **single items** and a price is for **one item**. A retail sale
> is counted as **cash** on the daily report (section 25). **Retail products are added under
> Products, not under Add Item.** How retail takings are paid beyond cash, tax on retail and returns
> are not decided yet: this chapter does not cover them. If a patient brings a product back or wants
> to pay a retail sale another way, ask the administrator.

### Steps

1. In the menu choose **Store**. The page **Products** says "Browse retail products and add them to
   today's sales draft." Each product shows its **Selling Price** and the **Available Items**. Press
   **Add to Sales** to put one item in today's draft: the screen says "W10 Toothbrush added to today's
   sales" and the card reads, for example, "16 (2 in cart)".
2. The panel on the right is **today's sales draft**: each product with its price × quantity, the
   buttons **Decrease** (**Remove** when only one is left) and **Add**, the **Total** and the button **Add to Daily Report**. Under it
   the page says that the items are kept on this device only, and that they are saved when the daily
   report is submitted.

   ![Store: Products and today's sales draft](screenshots/ch02-92-store-sales-draft.png)

   So a draft is not a sale yet. It belongs to **you, on this computer, for today**: on another
   computer it is not there. **Add to Daily Report** opens the daily report with the products under
   **Products Sold** and their total under **Retail sales (cash)** (section 25).
3. **Sales Reports**, the second page of the Store, lists the last 30 days of product sales: **Date**,
   **Total**, **Profit**, **Items**, **Transactions** and **View**.
4. In the menu choose **Inventory**. The page "Manage clinic inventory items and stock." shows the
   stock value and the tabs **All items**, **Low stock**, **Out of stock** and **Expiring soon**.
   Each row has the location, the unit, the category and the **Quantity**, in red when it is low. The
   small menu beside the page has **Clinic Inventory**, **Product Inventory** and **Suppliers**.
5. **Receive Stock** is for supplies that arrive. For each line choose the **Item**, the **Qty**, the
   **Unit cost** and the **Location**, and the **Expiry date** and **Lot #** if the item has them
   (**Add line** adds another item). Under the lines are **Supplier (optional)**, **Notes
   (optional)**, **Receipt / Supporting Document (optional)** and **Payment**: tick **Paid now** if
   the supplier was paid at once. A **Payment method** list then appears: choose how the supplier was
   paid. Leave **Paid now** unticked if the supplier will be paid later (the screen then says **On
   account (AP)**). Press **Receive Stock**. The Overview's **Low Stock Alert** opens this same sheet
   with the item filled in.

   ![Receive Stock](screenshots/ch02-93-receive-stock-sheet.png)

6. **Add Item** is for things the clinic **uses**, not things it sells: **Item Name**, **Unit**,
   **Category** (**Equipment**, **General**, **Lab Supply**, **Medication** or **PPE**),
   **Quantity**, **Minimum on hand**, **Location**, **Expiry product**, **Supplier** and a picture.
   Under **Category** the screen says **Retail products are added under Products.** On **Product
   Inventory** the button **Add Product** adds a retail product, and the list shows each product's
   **Cost Price** and **Profit/Loss**. Ask the administrator before you add one: the price and the
   stock are counted in single items (chapter 1, section 27).

   ![Add Inventory Item](screenshots/ch02-94-add-item-sheet.png)

7. In the menu choose **Catalog**. It says "Unified view of every item (retail + clinical). Edit
   items under Products or Inventory." The tabs **All**, **Sellable**, **Consumable**,
   **Prescription** and **Lab** show how many items there are of each kind; each row has **Name**,
   **SKU**, **Category**, **Capabilities**, **Stock** and **Price**. You only look things up here.

   ![The Catalog](screenshots/ch02-95-catalog.png)

### Check that it worked

- **Add to Sales:** the message, the right quantity and **Total** in the draft, and "(2 in cart)" on
  the card.
- **Add to Daily Report:** the same products and total show on the report (section 25).
- The Inventory list and the Catalog show the stock you expect.

### Mistakes to avoid

- Do not add a retail product under **Add Item**: it does not reach the Store.
- Count **single items**, never packs. Five packs of twelve is a quantity of 60.
- A draft belongs to one person, one computer and one day. Put it into the daily report the same
  day, from the same computer and login, or it is gone.
- A draft is not a sale: nothing changes in the stock until the daily report is submitted.
- Do not change a product's stock to make a report add up. Ask the administrator.

---

## 23. Expenses and petty cash

> **Who does it:** the receptionist records the day's small expenses; the administrator makes the
> categories and links them to the books (chapter 1, sections 25 and 26).
>
> **When:** when the clinic pays for something out of the till or the petty-cash box.
>
> **The rule:** every expense has a **category** the administrator made. Money leaves the clinic only
> by **Bank Transfer**, **Card / POS**, **Cash** or **Mobile Money**: **Wallet credit** and
> **Insurance** are not offered. **A lab is never paid here:** **Lab Work** is not in the list.
> Labs are paid from **Lab bills to pay** on the daily report (section 25). An expense row has no
> **Delete**.

### Steps

1. In the menu choose **Finance**. The small menu beside it has **Payments & Ledger**, **Credit
   Payouts**, **Expenses** and **Petty Cash**. Press **Expenses**. The page "Manage clinic
   operational expenses." lists each expense with its **Date**, **Category**, **Amount**, **Paid To**,
   **Payment Method** and **Attachment**. Click a row to read it: the box **Expense Details** shows
   everything, any receipt, and an **Edit** button. The row's **Open menu** has **View Details**, which
   opens the same box.
2. Press **Add Expense** and fill in the sheet:
   - **Category**: the choices are the categories the administrator made (here **Commission** and
     **Communications (SMS / Email)**).
   - **Amount (₵)**: in cedis, for example 5.
   - **Date**: it starts as today.
   - **Paid To** (or **Service provider** for a petty-cash category such as Communications): who was
     paid. The **+** button beside **Service provider** adds a new one.
   - **Payment Method**: **Bank Transfer**, **Card / POS**, **Cash** or **Mobile Money**.
   - **Attachment (Optional)**: a photo or PDF of the receipt.
   - **Note / Description**.

   Press **Create Expense**.

   ![Add Expense, filled in](screenshots/ch02-96-add-expense-filled.png)

3. The screen says **Expense created successfully.** The expense is the first row of the list. A
   petty-cash expense also shows **Petty cash review** in **Expense Details**: at or below the limit
   it says **Confirmed** and "Auto-confirmed: at or below the GHS 500 approval limit". An amount above
   the limit is marked **Over limit** on the Petty Cash page. It stays **Pending** (the **Pending** card counts
   such expenses) until an administrator confirms it: an expense above the limit is reviewed by someone
   other than the person who spent the money. Its row shows the words **An administrator confirms** where
   **Confirm** would be, and **Flag**.

   ![Expense Details](screenshots/ch02-97-expense-details.png)

4. **Import CSV**, at the top right of the page, loads many expenses from a file. The box lists the
   columns the file needs: press **Download Template CSV** and keep its columns as they are. Use it
   only when the administrator gives you a file.
5. Press **Petty Cash** in the small menu. The page says "Small cash expenses, tagged by category,
   with a manager review trail." Its four cards are **Box balance**, **Transactions**, **Total
   spent** and **Pending**. **Total spent** names what it adds up, for example **Total spent (all
   dates, flagged included)**, "(from 01 Nov 26, flagged included)" or "(01 Nov 26 to 30 Nov 26,
   flagged included)"; with one review status chosen it says "flagged only" or "pending only"
   instead. It adds up the rows the list shows, so **From**, **To** and **Status** change it. The
   **Box balance** counts the spending since its own start and leaves flagged rows out, so the two
   figures can differ. The list shows **Date**, **Category**, **Recipient**, **Amount**, **By**,
   **Status** and **Actions**. An expense lowers the box balance by its amount, counting from the day the
   line under the balance names (in the picture, "spend since 01 Dec 26": an expense of an earlier month is
   not in it). The list has the new row with your name under **By**. **From**, **To** and **Status** narrow
   the list.

   ![Petty Cash](screenshots/ch02-98-petty-cash.png)

6. **Record replenishment** is for cash you put **into** the box. The box says "Cash put into the
   petty-cash box. The balance restarts from this amount and counts petty disbursements from now
   on." Type the **Amount (GHS)** and, if you wish, a **Note (optional)**, and press **Record**.
   Count the box first: the balance restarts from the amount you type.

   ![Record replenishment](screenshots/ch02-99-record-replenishment.png)

7. **Flag**, at the end of a row, marks an expense as a suspected error: "Mark this as a suspected
   error / to follow up. A reason is required." Type the **Reason** and press **Flag**.
8. The other tabs of Petty Cash are **Service Providers** (people and companies paid for maintenance
   and repairs, with **Add provider**, **Edit** and **Delete**), **Staff** (staff who run errands,
   with **Add staff** and **Remove**) and **Settings** (which categories count as petty cash). These
   buttons are drawn only for a role that may update expenses, and the front desk may. Leave
   **Settings** to the administrator (chapter 1, section 25).

### Check that it worked

- The message **Expense created successfully.** and a new first row in **Expenses**.
- On **Petty Cash** the **Box balance** is lower by the amount, and the list has the row.
- The expense is in **Total expenses made** on the daily report (section 25).

### Mistakes to avoid

- Do not record a lab bill here: **Lab Work** is not offered. A lab is paid from **Lab bills to pay**
  on the daily report.
- Choose the method the money really left by: the day's counts are made method by method.
- Type the amount in cedis and check it before you press **Create Expense**.
- Press **Record replenishment** only for cash that really went into the box, and only after
  counting it.
- There is no **Delete**. A wrong amount is changed with **Edit**, which opens the same sheet filled
  in; do not add a second expense to correct the first. If the new amount is above the limit, a
  **Confirmed** expense goes back to **Pending** for an administrator.

**Hand-off.** An administrator confirms or flags each expense above the limit on **Petty Cash**.

---

## 24. The Payments & Ledger pages

> **Who does it:** the receptionist.
>
> **When:** to find a payment, print a receipt again, see who still owes, or reverse a payment
> recorded by mistake (section 17).
>
> **The rule:** this page lists the money recorded in the clinic's books. **Every method of a
> payment is its own row.** Nothing is deleted: a wrong payment is reversed, with a reason
> (section 17). Looking is safe; the row menu can move money.

### Steps

1. In the menu choose **Finance**, then **Payments & Ledger**. The page says "Payment records and
   outstanding invoices." **Refresh** reads the lists again, and **Accept Payment** opens the same
   sheet as the Overview's **Accept payment** (sections 8 and 9). Four tabs sit under the title.
2. **One-time Payments**: one row for each method of each payment, with its **Date**, **Patient**,
   **Amount**, **Method**, **Status** (**posted**, or **reversed**) and **Service Categories** (what
   it was for, for example **Wallet top-up**). **Filter...** finds a row by typing, **View** chooses
   the columns, and ten rows show at a time, with pages at the foot. At the end of a row, **Open
   menu** offers **Print Receipt**, **View Receipt** and **Reverse payment…** (section 17).

   A refund paid to a patient is listed here too, but it is not a payment: its **Status** reads
   **Refund** and its amount is red with a minus, for example "−GH₵10.00". A refund row cannot be
   reversed: its menu has no **Reverse payment…**. A payment to a supplier or to a specialist shows
   the red minus as well, but keeps its own status word, not **Refund**.

   ![One-time Payments](screenshots/ch02-100-payments-one-time.png)

3. **Plan Transactions**: the payments made on payment plans, with the same columns and the **Plan
   Type**, **Fixed** or **Flexible** (section 13).
4. **Outstanding Invoices**: the invoices that are not paid in full. Each row has the **Invoice #**,
   the **Patient** (press the name to open the record) and the patient's ID, the **Type** (**One
   Time** or **Plan Total**), the **Amount**, what is **Paid**, the **Balance** in red, the **Due
   Date** (a plan's due date, with "(overdue)" beside one that is late) and the **Status** (**Issued**
   or **Partially paid**). Only an invoice that still owes money is listed. To collect on one, open the
   patient's **Ledger** (section 16).

   ![Outstanding Invoices](screenshots/ch02-101-payments-outstanding.png)

5. **Pending Requests**: "Payment confirmations submitted from the patient app appear here." It
   stays empty until the clinic uses the patient app.

### Check that it worked

- You find the payment or the invoice you were looking for, with the right patient, amount and
  status.
- After a reversal the row reads **reversed** (section 17), and the list refreshes by itself.

### Mistakes to avoid

- Reverse only a payment recorded by mistake (section 17), never to "fix" a figure. A row marked
  **Refund** is not a payment and cannot be reversed.
- This list is not the till. The day's money received and refunds are on the daily report
  (section 25).
- Check the patient's name on a row before you print or reverse anything.

---

## 25. The daily report

> **Who does it:** the receptionist, or whoever closes the day, once a day.
>
> **When:** at closing time, for **today**. A day that was missed is submitted by an administrator:
> ask them.
>
> **The rule:** the report records the day's counts and money and **freezes** them. The money you
> count, method by method, must add up to **what should be in the till**: payments received and
> retail sales, less refunds paid out and expenses. The report is refused until it does.

### Steps

1. In the menu choose **Clinic Reports** (or press **Submit daily report** on the Overview). The
   page **Reports** says "Submit and review daily reports." It lists each report with its **Date**,
   **Payments**, **Expenses**, **Submitted By** and **Created**. A yellow box counts the **missed
   reports**, here "4 missed reports", lists their days and says "Please ask your administrator to
   submit them."

   ![Reports, with the missed days](screenshots/ch02-102-reports-list-missed.png)

2. Press **Add New Report**. The sheet **Submit Daily Report** says "Record today's patient counts,
   payments, expenses, and inventory usage." The **Date** starts as today. **Reload figures** reads
   everything again: the payments, the expenses, the lab bills, the products and the sales. Press it
   if something was recorded while the sheet was open.
3. Read the top of the form:
   - **Total checked-in patients** and **Total new patients**.
   - **Total payment received**: the money that came in today, listed one by one with the patient,
     the method, the amount and the time. A payment that was reversed, and a payment made from a
     patient's credit, are not in it.
   - **Refunds paid out**: the money you gave back to patients today (section 17).
   - **Retail sales (cash)**: what the Store's sales draft adds up to (section 22).

   ![The top of the daily report](screenshots/ch02-103-report-form-top.png)

4. Further down: **Total expenses made** (every expense of the day with its category, method, amount
   and note: section 23), **Inventory Used** and **Products Sold** (pick the items used up and the
   products sold; the Store's draft is already there for today's report) and **Restocking**: "Items
   recorded as restocked during the day. Stock is applied when the report is submitted." The Store's
   draft belongs to today only: if you change the **Date** to another day, its lines leave the report,
   and **Retail sales (cash)** with them; change the **Date** back to today and they return. A product
   you picked by hand stays.
5. At the foot, **Balance** shows the figure the till should hold: "Note: Individual balances must
   add up to GH₵1,200.00 (payments received and retail sales, less refunds paid out and expenses)".
   Here: GH₵1,185.00 received + GH₵30.00 retail − GH₵10.00 refunds − GH₵5.00 expenses =
   GH₵1,200.00. Count the money you hold for each method. Under **Payment Method** choose a method,
   type what you counted in **Balance left (GHS)**, and press **Add Payment Method** for the next
   method. The amounts must add up to the figure above. If you have paid a lab today, press **Record** on its bill first (step 7): the **Balance** falls by that amount. Then count.

   ![Lab bills to pay, and the Balance](screenshots/ch02-104-report-lab-bills-and-balance.png)

6. If they do not, **Submit Report** is refused with a red message at the top, "Balance amounts must
   add up to GH₵1,200.00. Current sum: GH₵100.00", and nothing is saved. Count again, press
   **Reload figures**, and compare with **Payments & Ledger** (section 24).

   ![The count does not add up](screenshots/ch02-105-report-balance-mismatch.png)

7. **Lab bills to pay** lists each lab case the clinic still owes: the case number, the lab, the
   patient, the amount and a **Method** box. The sheet says: "The cost of these lab cases is already
   on the books. When you pay the lab, check the amount, choose how you paid and press Record. You
   can submit the report with bills still unpaid." Choose how you paid (here **Mobile Money**) and
   press **Record** once, and only when you have really paid the lab. The screen says **Lab expense
   recorded**. The bill leaves the list (**0 bills to pay**), **Total expenses made** rises by the
   amount (here from GH₵5.00 to GH₵405.00) and the **Balance** falls with it (here from GH₵1,200.00
   to GH₵800.00). Count again after you press **Record**.

   ![After the lab bill is recorded](screenshots/ch02-106-report-after-lab-record.png)

8. **A day that was missed.** Change the **Date** to a past day and a yellow box says "Missed Report:
   This report is being submitted for a past date. Only an admin can submit missed reports — please
   ask your administrator." A past day does not carry today's Store draft: its lines leave the report
   until you change the **Date** back to today.

   ![A past day](screenshots/ch02-107-report-missed-day.png)

9. When the count adds up, press **Submit Report** once. If you press **Close** with entries typed,
   the sheet asks **Discard unsaved changes?**: "You have an unsaved daily report in progress. If you
   leave now, all entries will be lost." Choose **Keep editing** or **Discard**.
10. A submitted report is in the list. Click its row, or the three dots → **View Report**, to read
    it: the **Report Summary** with the counts, the payments received one by one, the refunds paid
    out that day, the expenses, the **Balances** by method, the products sold, a digest of the day
    (appointments, payments, inventory, messages, consents) and who submitted it and when. The
    Overview's **Recent Reports** card shows the latest reports, up to seven.

    ![A submitted report](screenshots/ch02-108-submitted-report.png)

### Check that it worked

- When your count adds up to the **Balance** figure and you press **Submit Report**, no red message
  appears and the sheet closes.
- After **Record** on a lab bill: **Lab expense recorded** and **0 bills to pay**.
- After you submit: the day is in the list of reports, with its **Payments**, **Expenses** and who
  submitted it.

### Mistakes to avoid

- Count the money first, then type it. Do not copy the figure the screen shows: your count is the
  check.
- Press **Record** on a lab bill only when the lab has really been paid. It writes the payment down.
- Press **Submit Report** once, and read every figure first: the report keeps the day's figures as
  they were.
- The Store's sales draft belongs to one person on one computer: open the report on the same
  computer and login that made the draft, the same day.
- Do not try to submit a missed day. Ask the administrator.

**Hand-off.** An administrator submits the days that were missed.

---

## 26. Propose a service or a price change

> **Who does it:** the receptionist proposes; an **administrator** approves.
>
> **When:** when the clinic offers a new service, or a price must change.
>
> **The rule:** you cannot change the price list yourself. What you send waits as **Pending** until
> an administrator approves it: the sheet says "Changes will be submitted for admin approval before
> going live."

### Steps

1. In the menu choose **Services**. The tab **Services** lists the price list: **Name**, **Code**,
   **Category**, **Amount** and **Approval** (**Approved** or **Pending**). The tabs **Application
   type** and **Tooth classes** are for reading.
2. To propose a new service press **New service**. The sheet **Create Service — Clinic** asks for the
   **Category** (**Clinic**, **X-ray** or **Lab**), the **Service name**, the **Amount (GHS)** and the
   **Application type** (**None (flat price)** for one price), and has the switches **Tax exempt**,
   **Active**, **Discount eligible** and **Pays doctor commission**. Leave the switches as they are
   unless the administrator told you otherwise: **Pays doctor commission** decides whether the doctor
   earns on the service (chapter 1, section 24). Press **Submit for approval**.

   ![A new service, sent for approval](screenshots/ch02-109-new-service-request.png)

3. The screen says **Service "…" submitted for approval.** The service is in the list with the word
   **Pending** (here the code SVC-000007).

   ![The pending service in the list](screenshots/ch02-110-services-pending.png)

4. To change an existing service, open the three dots at the end of its row → **Request change**. The
   sheet **Request a change — Filling** shows the service as it is now. Change the figure and press
   **Submit for approval**. The screen says **Change sent to an administrator for approval.** The
   service keeps its old figure until an administrator approves the change.

   ![Request a change](screenshots/ch02-111-request-a-change.png)

### Check that it worked

- **A new service:** the message **Service "…" submitted for approval.** The service shows
  **Pending** in your list, and the administrator sees it on the tab **Pending**.
- **A change:** the message **Change sent to an administrator for approval.** The service keeps its
  old figure in the list until the administrator approves the change.

### Mistakes to avoid

- Send a request once. Ask the administrator if you think it did not arrive.
- Type the price in cedis and check the name: the administrator approves what you send.
- A pending service is not live. Do not quote it to a patient until the administrator has approved
  it.

**Hand-off.** The administrator sees the request in **Services**, on the tab **Pending** ("Pending new
services": the service and its amount, with **Approve** and **Reject**), and decides.

---

## 27. My profile, and the Messaging entry

> **Who does it:** everyone who signs in.
>
> **When:** to check who you are signed in as, to change your password, and to know what your menu
> holds.
>
> **The rule:** your menu shows only what your role may use. An entry that is not there is not for
> your role: ask the administrator rather than looking for another way in. **Never share your
> login**, and sign out when you leave a shared computer.

### Steps

1. Press your name at the top right. The menu shows your name, your role (**Receptionist**), your
   e-mail, **My profile** and **Sign out**.
2. **My profile** says "Your details, the password you sign in with, and where you are signed in."
   - **Your details**: your name, e-mail, phone and role. You only read them here; if one is wrong,
     ask the administrator.
   - **Change your password**: type the **Current password**, then the **New password** and the
     **Confirm new password**, and press **Change password**. The page lists the rule: at least 12
     characters, and not the account's e-mail address, a common word or the clinic's name (chapter 1,
     section 1). Changing it signs you out on every other device and app.
   - **Where you're signed in**: the devices signed in as you, and the button **Sign out my other
     devices**.

   ![My profile](screenshots/ch02-112-my-profile.png)

3. **Your menu.** Press the button at the top left to open the labelled menu. As a receptionist you
   see, in this order:
   - **Overview**: your day at a glance (section 19).
   - **Patient Records**: find, register and correct patients, and keep their papers (sections 1 to 4).
   - **Scheduling**: the calendar, today's visits, reminders and blocked times (sections 5 to 7, 18
     and 20).
   - **Activity**: the day's visits with their money buttons (sections 8 to 16).
   - **Services**: the price list, and your proposals (section 26).
   - **Finance**: **Payments & Ledger**, **Credit Payouts**, **Expenses** and **Petty Cash**
     (sections 17, 23 and 24).
   - **Store**: **Products** and **Sales Reports** (section 22).
   - **Inventory**: **Clinic Inventory**, **Product Inventory** and **Suppliers** (section 22).
   - **Catalog**: a list of every item, for looking things up (section 22).
   - **Labs**: lab cases (section 14).
   - **Clinic Reports**: the daily report (section 25).
   - **Ortho Consent**: the signed orthodontic consent scans (section 21).

   ![The menu as a receptionist sees it](screenshots/ch02-113-side-menu.png)

4. **What is not in your menu:** **Messaging** (the clinic's text and e-mail campaigns), **Settings**,
   **Specialists**, **Access Management**, **Insurance**, and the **HR app**. They belong to the
   administrator or to other staff, so your role does not open them. **Insurance** is hidden for everyone
   until the clinic uses it (chapter 1, section 18). The **Team app** is a separate app that you sign in to
   with the same login, for your own payslips, requests and training: the technical contact gives you its
   address.

### Check that it worked

- Your name and role show at the top right, and **My profile** opens your details.
- The menu has the twelve entries above and no **Messaging**.

### Mistakes to avoid

- Do not sign in as someone else, and do not let someone use your login.
- Press **Sign out my other devices** only when you mean to end every other session of yours.
- Choose a new password nobody can guess, and do not write it on the desk.
- Press **Sign out** (in the name menu) when you leave a shared computer.

---

## Before the clinic goes live

Tick each line.

- [ ] You have signed in once with the first password the administrator gave you, **chosen your own
      password**, and nobody else knows it (chapter 1, sections 12 and 13; section 27).
- [ ] The till has been counted (section 25), and the petty-cash box has been counted and its amount
      recorded with **Record replenishment**, by you or by the administrator (section 23).
- [ ] **Clinic Info** holds the clinic's phone and address (chapter 1, sections 4 and 17): the receipts
      and the prescriptions print them.
- [ ] You have taken a practice patient through one whole visit, from registration to receipt
      (sections 1 to 17), and found the payment on **Payments & Ledger** (section 24).
- [ ] Every doctor is in the booking list and the five appointment types are set (chapter 1,
      sections 10 and 11), and you have booked, moved and cancelled a practice visit (sections 5
      and 7).
- [ ] You have opened the daily report once and know the check: payments received and retail sales,
      less refunds and expenses (section 25), and that a missed day is the administrator's to submit.
- [ ] You know which buttons move money: **Record Payment**, **Post payment**, **Reverse payment**,
      **Top up**, **Post refund**, **Create Expense**, **Record replenishment**, **Receive Stock**
      with **Paid now**, and **Record** on a lab bill. Each is pressed once.
- [ ] Texts go only to numbers that belong to the patient or the guardian and that they gave you:
      check the number before **Register Patient**, **Send reminder**, **Send SMS** or **Remind**
      (sections 2, 6, 18 and 19).
- [ ] Every front-desk computer allows sound for the portal, so the 30-minute notice can ring
      (section 19; chapter 1, section 10).
- [ ] Pop-ups are allowed for the portal in the browser: receipts open in a small window (section 8).
- [ ] The clinic keeps the signed paper of an orthodontic consent, and its scan opens from the consent page
      (section 21).

## Not in this chapter

- **Insurance.** It is hidden until the clinic uses it; the administrator switches it on (chapter 1,
  section 18). It is not in your menu and not offered at the desk.
- **Online and patient-app bookings.** The **Requests** tab on Scheduling lists bookings asked for
  from the clinic's website or the patient app, and **Pending Requests** on Payments & Ledger lists
  payments confirmed from the patient app. Both were empty, so turning a request into a visit is not
  covered. The patient app itself is not covered either.
- **The HR app and the Team app.** They are not covered here.
- **The administrator's set-up** (chapter 1): prices, doctors, categories, accounts, each lab's price
  list and the **Lab Work** category.
- **The doctor's work** (chapter 3): examination, estimate, treatment plan and prescription.
- **Lab cases for an external lab, pausing or cancelling a payment plan, credit notes and voids.**
  They are not walked here; ask the administrator.
- **Retail returns, tax on retail, and how a retail sale is paid beyond cash.** These are decisions
  waiting for the owner and the accountant. If a patient asks, ask the administrator.
- **The other consent pages** beside **Ortho Consent**: **All Consents**, **Pending** and **Sign**.
