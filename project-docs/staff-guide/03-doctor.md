# Chapter 3 — Doctor: seeing the patient

This chapter is for the **doctor**. It follows one visit from the moment the patient is in your chair to
the prescription and the treatment, then shows the other screens a doctor uses. Follow it from the top, on
a practice patient, before you see real ones.

*The pictures were taken on a practice copy of the system. The people in them (Dr. Mathias Elorm, the
patient Esi Appiah and a few other sample patients), their prices and their phone numbers are samples; real
contact details are blurred. The address bar is not shown. Use the addresses your technical contact gives you.*

## How this chapter is laid out

Sections 1 to 12 each have the same four parts, so you can find your place quickly:

1. **A grey box** that says who does the job, when, and the rule to follow.
2. **Steps**, numbered, with pictures.
3. **Check that it worked** — what you should see when it is right.
4. **Mistakes to avoid.**

The sections follow one visit in the order it happens. Where reception or the administrator takes over, one
line says what they do, so you know why a screen is waiting. Sections 13 and 14 are short lists.

## What you need before you start

- A **login the administrator made for you**, with the Doctor role, and your first password. At your first
  sign-in you choose your own (chapter 1, section 13).
- The administrator's set-up from chapter 1 that a doctor works from: your **Registration number**, printed
  on prescriptions (section 19); the clinic's phone and address in Clinic Info (section 17); the services and
  prices (section 8); the doctors' option lists (section 20); the X-ray types, each with one priced X-ray
  service (section 21); and the medicines you prescribe, with their stock, in the Catalog (section 22).
- The front desk. Booking, check-in, seating, payment and completing a visit are reception's work (chapter 2).
  This chapter says what reception does only so that you know what to expect.
- A practice patient to follow along with.

## A map of one visit

1. **Reception** books the visit (ticking **Requires estimate** when you price the treatment after the
   examination), checks the patient in with the consultation fee and seats the patient in your chair.
2. **You** open the patient, record the visit in a case, take X-rays if you need them and send an estimate to
   reception.
3. **Reception** confirms the estimate and takes the payment. The treatment plan then exists.
4. **You** prescribe, do the treatment and mark each item of the plan done. **Reception** completes the visit
   and collects anything still owed.

## Contents

1. Your Overview and the day's list
2. Start a case and record the visit
3. The dental chart
4. X-rays: add, view, share
5. The estimate: price the treatment and send it to reception
6. The treatment plan from the issued estimate
7. The prescription: write and print
8. Treatment done: mark the item completed
9. Medical Records: cases, estimates and plans, prescriptions
10. Doctor Reports: your week
11. Notifications and My profile
12. Screens you can look at but not change
13. Before the clinic goes live
14. Not in this chapter

---

## 1. Your Overview and the day's list

> **Who does it:** the doctor.
>
> **When:** at the start of the day, and whenever you want to see who is waiting.
>
> **The rule:** the Overview and the day's list show **your** visits and **your** notes. Reception books,
> checks in, seats and completes visits; you look at them and do the clinical work. Your calendar is
> read-only: you cannot book, move or cancel from it.

### Steps

1. Sign in. The first page is the **Overview**, headed "Welcome back" and your first name. It has four cards:
   - **New patients/day**: patients registered today. Its small line reads "Registered at the clinic
     today": it counts everyone registered at the clinic, not only your patients.
   - **Notes to write**: "Waiting for a note", the visits of yours that still need a note.
   - **Booked Appointments**: "Total booked today".
   - **Checked in**: "Checked-in today". A patient who has been seated in the chair counts here too.

   ![The doctor's Overview](screenshots/ch03-01-overview.png)

2. Under the cards, **Pending Appointments** ("Your scheduled appointments") lists your visits that are
   still to come or under way today, the patient in the chair included. **Recent Medical Records** ("The
   stages you saved most recently") lists the last stages you saved, with the patient, the stage, the time
   and the case number. Press a row to open the patient or the case.

   Under the patient's name each row names the stage and, after a dot, what it holds. For an **Examination**
   stage the line says:
   - for a **Dental Chart**, the conditions marked on it, each named once and with no tooth number, for
     example "Caries / Decay, Filled" (with more than three, the first three and then "+2 more");
   - for **Gen. Findings**, the examination type, a dash and your notes (or the type alone, or the notes
     alone), else a count such as "2 images";
   - "Examination" alone, when the stage holds none of these.

3. Open the menu button (top left) and choose **Activity**. This is the day's list: "The day's visits — your
   clinical queue." Each visit is a row: the patient's name (press it to open the patient), the badges beside
   it, and below it the time, the visit type and the phone number. The buttons are on the right.

   ![The day's list with a patient in the chair](screenshots/ch03-02-activity-day-list.png)

4. Read the badges:

| Badge | What it means |
|---|---|
| **Scheduled**, **Confirmed**, **Rescheduled** | The patient has not arrived. **Confirmed**: the patient confirmed the visit. **Rescheduled**: reception moved it. |
| **Checked in** | The patient has arrived and reception has checked them in. |
| **In chair** | Reception has seated the patient. |
| **Requires estimate** | The visit was booked doctor-first: you price the treatment after the examination. |
| **Needs estimate** | The patient is here and your estimate is awaited. |
| **Estimate ready** | You have sent your estimate to reception (section 5). |
| **Invoiced** | Reception has confirmed your estimate and the invoice is made, but nothing is paid yet. The treatment plan already exists (section 6). |
| **Partially paid** | Part of the bill is paid and part is still owed. |
| **Estimate paid** | Reception has confirmed your estimate and taken the payment (section 6). It is the word for a visit that went through you: booked doctor-first, or one you made an estimate for. |
| **Invoice paid** | The visit never had an estimate. Reception billed it directly and that invoice is paid. |
| **Note pending** | You have not saved anything for this visit yet. It goes when you save your first stage (section 2). |
| **Completed** | Reception has completed the visit. It moves to **Done**. |

**Estimate paid** and **Invoice paid** name only the invoice the row covers: your estimate, or the visit's
own invoice. They say nothing about any other invoice of the patient, such as an X-ray charge raised on its
own: reception collects those (chapter 2). Reception's own list says plain **Paid**.

5. The arrows beside the date box show another day, and **Refresh** reloads the list. The buttons on a row
   are **Create estimate**, **Skip**, **View estimate**, **Create treatment plan** or **View Treatment Plan**
   (sections 5 and 6), and a red **Cancel**.
6. When reception completes a visit it moves to **Done**, at the bottom of the list. A done visit is not work
   to do: only **View estimate** and **View Treatment Plan** are left on it.

   ![A completed visit under Done](screenshots/ch03-03-activity-done-section.png)

7. Choose **Scheduling** for your own calendar. It shows your visits by month. **Today's Appointments**, on
   the right, has two tabs, **Today** and **Unavailable**, and a finished visit moves to **Done** there too.
   Press a visit to read its details: the window has no button except **Close**. **Unavailable** lists the
   times you are marked unavailable and says: "Ask reception to block your time."

   ![Your calendar, read-only](screenshots/ch03-04-scheduling-calendar-read-only.png)

Reception books, checks in and seats the patient; the visit reaches your list as soon as the patient is
checked in.

### Check that it worked

- The Overview greets you by name and shows the four figures, with no error message.
- A patient reception has seated shows under **Pending Appointments** as **In chair**, and the **Booked
  Appointments** and **Checked in** cards count the visit.
- In **Activity** the patient's row says **In chair**.

### Mistakes to avoid

- Do not look for **New**, **Walk-in** or **Block Time** on your calendar. Booking, check-in, seating,
  completing a visit and blocking your time are reception's.
- Do not read **Notes to write** as "today's patients": it counts every visit of yours that is still waiting
  for a note.
- Do not press the red **Cancel** unless the visit really will not take place.
- If **Activity** says "Your account isn't linked to a doctor profile.", your login has no doctor profile
  behind it, so the list cannot show your visits. Tell the administrator (chapter 1, section 11).

---

## 2. Start a case and record the visit

> **Who does it:** the doctor.
>
> **When:** when the patient is in your chair.
>
> **The rule:** a **case** is the patient's chart for a course of care, and everything you record goes into
> it as **stages**. Stages saved on the same day make one visit. Keep **one case for one visit**: while
> today's case is still empty, **New case** takes you back to it instead of starting another. A stage you
> remove leaves the case, but the system keeps a record of it.

### Steps

1. In **Activity**, press the patient's name. (Or choose **Patient Records** in the menu, type part of the
   name, the phone number or the patient ID, and press the patient.) The record opens on the **Medical
   Records** tab. Press **Cases**.

   ![The patient's Cases tab, before the first case](screenshots/ch03-05-patient-cases-new-case.png)

2. Press **New case**. The case opens at once and the screen says "Case created". There is no form to fill
   in.
3. Look at the case page. At the top are the case number, the **Open** badge and who made it. On the right is
   **Visit Details** with **Add stage**. On the left is the **Visit Calendar**, which shows the days with
   visits. At the top right are the printer (**Print case**), **View Plan** (it appears once the case has a
   plan: section 6) and **Close case**.
4. Go back to **Cases** and press **New case** again while the case is still empty. The screen says "Opened
   today's case CASE-00008" and takes you to the same case.

   ![New case, pressed again, opens today's case](screenshots/ch03-06-new-case-opens-todays-case.png)

   Once the case has stages, **New case** starts a second case. Use it then only for a separate course of
   care.

5. Press **Add stage**. The list offers nine kinds of stage. There is no stage for a treatment plan: the plan
   comes from the estimate (section 6).

   ![The kinds of stage](screenshots/ch03-07-add-stage-types.png)

6. Choose one. Each form begins with **Visit date**, today's date. The lists you choose from were made by the
   administrator (chapter 1, section 20). Press **Save stage** when the form is done; the screen says "Stage
   added".

| Stage | What you record |
|---|---|
| **Presenting Complaint** | what the patient reports now: complaints from the list, and notes |
| **History of Presenting Complaints** | earlier occurrences of the same complaint |
| **Past Medical & Surgical History** | conditions and procedures from the list, and notes |
| **Drug History & Allergies** | the medicines the patient takes and the known allergies, each from its own list |
| **Social History** | smoking, alcohol and similar, from the list |
| **Examination** | **Gen. Findings** (an examination type, images and notes; the button is **Save findings**) or **Dental Chart** (section 3) |
| **Diagnosis** | ICD-10 codes, searched by code or title |
| **Prescription** | section 7 |
| **Review** | a visit note, tied to a plan item if you wish (section 8) |

7. Example: choose **Presenting Complaint**, open **Presenting complaint**, press **Toothache** and
   **Sensitive teeth**, type what the patient says in **Additional notes**, and press **Save stage**.

   ![A presenting complaint, filled in](screenshots/ch03-08-stage-presenting-complaint.png)

8. Example: choose **Diagnosis**, open **ICD-10 codes**, type "caries", press the code that fits (for example
   "K02.1 Caries of dentine"), add notes and press **Save stage**.

   ![A diagnosis with an ICD-10 code](screenshots/ch03-09-stage-diagnosis-icd10.png)

9. The saved stages stand in the order you saved them, each with its name, the time and "by" your name. Press
   a stage's bar to open it.

   ![The stages saved on one case](screenshots/ch03-10-case-stages-saved.png)

10. The pencil (**Edit**) on a stage reopens its form. The bin (**Delete**) asks first: "Remove stage. This
    takes the stage off the case. The system keeps a record of who removed it and when." Press **Cancel** to
    keep the stage, or **Remove**. For a prescription stage the question adds: "Stock already taken for it is
    not put back."

    ![The question before a stage is removed](screenshots/ch03-11-remove-stage-question.png)

### Check that it worked

- The stages show under the visit date, each with its name, its time and your name, and the complaint you
  chose shows under the case number.
- In **Activity** the patient's **Note pending** badge has gone. On the Overview, **Notes to write** is one
  lower and **Recent Medical Records** lists your newest stage.
- The patient's **Cases** tab lists one case for the visit.

### Mistakes to avoid

- Do not press **New case** again once the case has stages unless you want a separate case: it opens a
  second one.
- Do not remove a stage to correct a typo. Press the pencil and change it (a prescription's quantity is the
  exception: see section 7).
- Do not remove a prescription stage to take a prescription back: the stock it took is not put back. Tell the
  person who looks after the stock.

---

## 3. The dental chart

> **Who does it:** the doctor.
>
> **When:** during the examination, when teeth need marking.
>
> **The rule:** the chart is part of an **Examination** stage. Teeth are numbered the **FDI** way, the
> numbering the clinic chose in Settings (chapter 1, section 20). The patient's right side is on the left of
> the picture, so the upper teeth run 18 to 11 and 21 to 28, and the lower teeth 48 to 41 and 31 to 38. Tooth
> 46, the lower right first molar, is the third tooth from the left in the bottom row.

### Steps

1. In the case press **Add stage**, then **Examination**, then **Dental Chart**. (**Gen. Findings** is for
   written findings.)
2. Hover over a tooth. A small box gives its number, its name and the other numberings, for example "Tooth:
   46, Type: First Molar, Universal: 30, Palmer: 6LR".

   ![The box that names a tooth](screenshots/ch03-12-dental-chart-tooth-number.png)

3. Press the tooth. Its number appears under **Tooth(s) selected**. Press more teeth to select several.
4. Open **Select condition** and choose one: Caries / Decay, Filled, Crown, Missing, Root Canal, Implant,
   Bridge, Fracture / Crack, Calculus / Tartar or Abscess. Press **Mark**. The teeth move to **Marked
   conditions**, each condition with its colour. The small cross beside a marked condition removes it. Select
   other teeth and mark them in the same way.
5. Add **Chart notes** if you wish and press **Save chart**. The screen says "Stage added".
6. Open the saved stage in the case. The teeth are coloured, and under the chart are the conditions with
   their tooth numbers, for example "Caries / Decay — 46".

   ![The saved chart on the case](screenshots/ch03-13-dental-chart-saved.png)

7. To look at the chart again or change it, press the pencil on the stage. The sheet **Edit stage** opens with
   the same teeth marked. Press **Update chart** to save a change, or **Cancel**.

   ![The same chart, reopened](screenshots/ch03-14-dental-chart-reopened.png)

### Check that it worked

- After **Mark**, **Tooth(s) selected** reads "None selected" again and **Marked conditions** lists the
  condition and the tooth numbers.
- The saved stage shows the same teeth in the same colours.
- Reopened with the pencil, the sheet shows the same teeth and the same chart notes.

### Mistakes to avoid

- Choose the teeth before the condition. **Mark** stays dim until a tooth and a condition are both chosen.
- If you are not sure which tooth you pressed, hover over it and read its number before you save.

---

## 4. X-rays: add, view, share

> **Who does it:** the doctor.
>
> **When:** after an X-ray is taken, to put the image on the patient's record.
>
> **The rule:** an X-ray is charged to the patient **when it is saved**, at the price of the X-ray service
> linked to its type (chapter 1, section 21), so the **X-ray type** is required: the sheet will not save
> without one. The screen tells you what was charged. **Sharing** makes a link and a six-digit code, which
> you copy and give to the recipient yourself.

### Steps

1. Choose **X-rays** in the menu. The page lists the X-rays, newest first, with the card **X-rays today** and
   the filters **Patient**, **From**, **To** and **Type**.
2. Press **Add new X-ray**. Fill in the sheet:
   - **Patient**: type a name and press the patient.
   - **X-ray type**: required, with a star beside its name like **Patient** and **Image**. Choose it every
     time, for example **Periapical X-ray** or **Panoramic (OPG)**. The line under the box says "The price
     comes from the type." If the clinic has no X-ray type yet, the list says "No types configured" and the
     line under the box says "No X-ray types yet. Ask an administrator to add them in Settings → Imaging →
     X-ray Types." If the types cannot be read, the line under the box says "Could not load the X-ray
     types." and has a **Try again** button.
   - **Taken by**: the doctors' names are listed; choose the doctor who took it.
   - **Captured on**: today's date.
   - **Image**: drop a PNG or JPG on the box, or press it to browse.
   - **Notes**: optional.

   ![The Add X-ray sheet](screenshots/ch03-15-xray-add-sheet.png)

3. Press **Save X-ray**. It stays dim until **Patient**, **X-ray type** and **Image** are all filled in. The
   screen says what was charged: "X-ray saved. Charged GH₵40.00 on invoice INV-2026-00017." The new X-ray is
   at the top of the list and **X-rays today** has gone up.

   ![The X-ray saved and charged](screenshots/ch03-16-xray-saved-charged.png)

4. If nothing can be charged, the X-ray is still saved but the message is yellow, and it says why. The usual
   cause is that the type has no priced service: "X-ray saved. Nothing was charged: this X-ray type has no
   price yet. An administrator must price it in Services (an X-ray service linked to this type)."

   ![An X-ray saved with nothing charged: the type has no price](screenshots/ch03-17-xray-saved-nothing-charged.png)

5. Press **View** on a row. The page shows the image, the patient and the date, the notes (the doctor's name
   is added to them), **Print**, and **Sharing**.

   ![The X-ray page](screenshots/ch03-18-xray-detail.png)

6. To share the X-ray, type the **Recipient name**, choose the **Expiry** (**24 hours**, **7 days** or **30
   days**) and press **Make shareable**. The screen says "Shareable link created".
7. The Sharing box now says **Shared** and shows the **Link** and the **Access code**, each with a **Copy**
   button, and "Shared with (the name) • Expires (the date and time)". Give the link and the code to the
   recipient yourself. In the picture they are blurred.

   ![The link and the code for a shared X-ray](screenshots/ch03-19-xray-shared-link.png)

8. **Revoke access** ends the share at once and asks nothing. The box then says **Revoked**, "Previous share is
   revoked. Enter a recipient name and generate a new link.", and offers **Re-share**.

The charge is an ordinary invoice, issued to the patient and unpaid until reception collects it.

### Check that it worked

- The message names the invoice, or says that nothing was charged and why.
- The new row shows today's date, the patient, the type and **Internal**, and **X-rays today** has gone up.
- After **Make shareable** the box says **Shared** and shows when the link expires.

### Mistakes to avoid

- If the message says "this X-ray type has no price yet", the patient has not been charged. Tell the
  administrator to link a service to that X-ray type (chapter 1, section 21).
- Do not look for the X-ray among the services of an estimate: it is charged when it is saved, and the
  estimate's list does not offer it.
- Give the link and the code only to the person named in **Recipient name**, and revoke the share when it is
  no longer needed.

---

## 5. The estimate: price the treatment and send it to reception

> **Who does it:** the doctor.
>
> **When:** after the examination, when the patient's row says **Needs estimate**.
>
> **The rule:** you choose services from the clinic's price list and the system works out the prices. The
> estimate goes to reception, who confirm it and take the payment: you never take money. Your note on the
> estimate is for the clinic; reception reads it as "Note from the doctor".

### Steps

1. In **Activity**, press **Create estimate** on the patient's row. The sheet **Create estimate** opens, with
   the patient's name: "Pick services and set the variant, tooth class, and quantity. The total previews
   live." **Create estimate** stays dim until a service is added.
2. Open **Add service** and press a service. The clinic's price list is offered with each price (in the
   practice copy: Consultation, Extraction, Filling, and Scaling and Polishing). An X-ray is not offered:
   it is charged when it is saved. Add as many services as the treatment needs.
3. Set each line:
   - **Variant**, where the service has variants (Filling has **Default**, **Amalgam** and **Composite**).
     The price follows the variant.
   - **Qty (max 32)**.
   - **Surcharge Type** and **Discount Type**: **None**, **Percent (%)** or **Amount (GHS)**. A **Value**
     box appears, and a discount also has **Reason (optional)**.

   The line shows its price, for example "GH₵250.00 × 1 = GH₵250.00 · discount: -GH₵25.00", and **Estimated
   total** follows.

   ![The estimate sheet, filled in](screenshots/ch03-20-estimate-dialog.png)

4. Type a **Note (optional)** for reception, for example what you agreed with the patient. Choose the **Visit
   frequency**: **Single visit** or **Multiple visits**.
5. Check the **Estimated total** and press **Create estimate**. When you press it, a surcharge of more than
   double the line's price asks first. The question **Large surcharge** says: "One or more surcharges more
   than double a line's standard price. Double-check the entered value before continuing — this can't be
   undone once the estimate is sent to reception." Press **Cancel** to go back and correct the figure; press
   **Add anyway** only when it is right.

   ![The question about a very large surcharge](screenshots/ch03-21-estimate-large-surcharge.png)

6. When the estimate is created, the screen says "Estimate ready — sent to reception." The row now says
   **Estimate ready**.

   ![The row after the estimate is sent: the plan button is grey](screenshots/ch03-22-estimate-ready-plan-greyed.png)

7. Press **View estimate** to read it as reception will: the invoice number with a short line beside it
   ("Awaiting reception to confirm and take payment." until reception confirms, then "This estimate has been
   confirmed by reception."), the **Note from the doctor**, "Visits: Single visit", each line at its price
   after any discount, and the total.

   ![The estimate as reception will read it](screenshots/ch03-23-estimate-view.png)

8. **Create treatment plan** is grey. Hover over it and it says: "Reception must confirm the estimate before a
   treatment plan can be created." Section 6 follows from here.
9. **Skip** is for a visit that needs no estimate. Its hint reads "Skip the estimate — reception bills
   directly." It asks first: "Skip the estimate for this visit?" The box says "Reception will bill this
   visit directly. If you change your mind, reception can send it back to you once the patient has arrived,
   as long as nothing has been billed yet." Press **Skip** to go ahead; the screen says "Estimate skipped — reception will bill directly."
   Press **Keep** and nothing is sent; the Escape key and a press outside the box do the same. Reception's
   row then offers **Create invoice**, and, once the patient has arrived, a small stethoscope button (hover:
   Send to doctor for an estimate) brings the visit back to you, as long as nothing has been billed yet.

   ![The question before an estimate is skipped](screenshots/ch03-41-skip-estimate-question.png)

Reception now sees the visit as **Estimate ready** and **Unpaid estimate**, presses **Confirm & pay**, reads
your note and takes the payment.

### Check that it worked

- The screen says "Estimate ready — sent to reception." and the row says **Estimate ready**.
- **View estimate** shows the services, each line at its price after any discount, the note, the visit
  frequency and the total you entered.

### Mistakes to avoid

- Press **Skip** only when no estimate is needed. It asks first (press **Keep** to go back). After you press
  **Skip**, only reception can send the visit back to you, and only once the patient has arrived and while
  nothing has been billed.
- Check a large surcharge before you create the estimate: the screen says it "can't be undone once the
  estimate is sent to reception".
- Keep the note to what reception needs to know. Reception reads it when taking the payment.

---

## 6. The treatment plan from the issued estimate

> **Who does it:** the doctor.
>
> **When:** after reception has confirmed the estimate.
>
> **The rule:** the system makes the treatment plan when reception confirms the estimate: one item for each
> service on the estimate, at the price on the estimate. It opens inside the case you already have for the
> visit. Changing the status of one item changes only that item.

### Steps

1. Until reception confirms the estimate, the row says **Estimate ready** and **Create treatment plan** is
   grey (section 5).
2. When reception has confirmed the estimate and taken the payment, the row says **Estimate paid** and the
   button now reads **View Treatment Plan**. Until the payment is complete the row may say **Invoiced**
   (nothing paid yet) or **Partially paid**. On an **Invoiced** row **View Treatment Plan** is already
   there, because the plan is made when reception confirms the estimate.

   ![The paid visit, with View Treatment Plan](screenshots/ch03-24-paid-view-treatment-plan.png)

3. Press **View Treatment Plan**. The plan opens: the case number, "Plan from Estimate INV-2026-00018", its
   status (**created**), the total, the date and the number of procedures, and one item for each service,
   with its status (**pending**) and its price.

   ![The treatment plan](screenshots/ch03-25-treatment-plan.png)

4. Press an item to open it. **Status:** offers **Pending**, **Scheduled**, **Completed** and **Cancelled**.
   Choose one; the screen says "Item status updated". Only that item changes: the other items and the total
   stay as they were.

   ![One item set to Scheduled](screenshots/ch03-26-plan-item-status.png)

5. The **Plan Status** buttons (**In Progress**, **Completed**, **Declined**) with **Save** are for the whole
   plan. This chapter changes items only. Close the plan with the cross at the top right.
6. The patient's **Cases** tab, and the **Cases** list in **Medical Records**, now show the plan beside the
   case: "Plan from Estimate INV-2026-00018". On the case page, **View Plan** (top right) opens the same plan.

### Check that it worked

- The plan lists each service of the estimate as an item, at the estimate's prices, in the case you already
  had for the visit.
- After you change one item, the other items and the total are unchanged.

### Mistakes to avoid

- Do not wait for **Create treatment plan** to turn on. Once reception has confirmed the estimate the plan
  already exists and the button reads **View Treatment Plan**. While the button is grey, reception has not
  confirmed yet.
- Do not set an item to **Completed** before the treatment has been done (section 8).

---

## 7. The prescription: write and print

> **Who does it:** the doctor.
>
> **When:** when the patient needs medicine.
>
> **The rule:** a prescription is a stage of the case. Choose each medicine from the Catalog so that the
> stock follows, and type the **Quantity to dispense**: saving takes that many from the stock. The paper
> carries the clinic's details and the doctor who wrote the prescription.

### Steps

1. In the case press **Add stage**, then **Prescription**.
2. Press the box **Search Prescriptions or type a new drug name** and type the first letters. The medicines in
   the Catalog appear with their stock (for example "Amoxicillin 500mg capsules" with "15 in stock" under
   it). Press one. A drug you type that is not in the Catalog is free text: the screen says "Not linked to
   inventory — free-text drug."
3. Fill in the drug:
   - **Dosage**: the number and the unit (mg).
   - **Frequency**: it reads **Select how often** until you choose. Open it and choose, for example **Twice
     daily**.
   - **Duration (days)**: it starts at 5.
   - **Quantity to dispense**: it starts at 1 for a medicine from the Catalog and is empty for free text.
     You must enter it.
   - **Notes for prescriber / Instructions (Optional)**: for this drug.

   Press **+ Add Prescription** for another drug. **General notes** is for the whole prescription.
4. If the quantity is more than the stock, the screen warns. For example, with 5 in stock and a quantity of 10:
   "Only 5 in stock — saving takes it to −5." Check the quantity before you press **Save stage**.

   ![The warning when the quantity is more than the stock](screenshots/ch03-27-prescription-stock-warning.png)

5. Press **Save stage**. The screen says "Stage added", and the case shows a card for the prescription: the
   drug with "Inventory · qty 10", the dosage, frequency, duration ("5 days", or "1 day") and notes, and the
   general notes. The stock in the **Catalog** goes down by the quantity, once, when the prescription is
   first saved.

   ![The prescription on the case](screenshots/ch03-28-prescription-on-case.png)

6. To print, choose **Medical Records** in the menu, then **Prescriptions**, and press the patient's row. The
   prescription opens with **Print** and **View case**.

   ![The prescription before printing](screenshots/ch03-29-prescription-dialog.png)

7. Press **Print**. A new window opens with the prescription and your browser's print box appears.
8. This is what the paper carries: the clinic's name, phone and address (from Clinic Info), "PRESCRIPTION",
   the **Date** it was written, the patient's name, **Age** and **Patient ID**, each drug with its dosage,
   frequency, duration, quantity and notes, the general notes, then **Prescribed by** (the doctor who saved
   the stage), **Reg. No.** and **Signature / stamp**.

   ![The printed prescription](screenshots/ch03-30-prescription-print.png)

9. Sign or stamp the paper on the **Signature / stamp** line.

### Check that it worked

- The case shows the prescription card, and the Catalog's stock for the medicine went down by the quantity
  when you first saved the prescription (in the practice copy, 15 became 5).
- **Prescribed by** shows your name, and **Reg. No.** shows the number the administrator typed. If no number
  was typed, the paper still prints and the **Reg. No.** line is empty, to write on by hand.

### Mistakes to avoid

- Do not leave **Frequency** on **Select how often**: the screen says "Choose how often to take (the drug)"
  and saves nothing.
- Do not leave **Quantity to dispense** empty on a free-text drug: the screen says "Enter the quantity to
  dispense for (the drug)" and saves nothing.
- Do not remove a prescription stage to undo it: "Stock already taken for it is not put back."
- Editing a saved prescription changes what is printed, not the Catalog's stock. The **Edit stage** sheet
  says so under **Quantity to dispense**, for a medicine from the Catalog: "Changing the quantity here does
  not change the stock." If the quantity was wrong, tell the person who looks after the stock (chapter 1,
  section 22).

  ![The Edit stage sheet, with the note under Quantity to dispense](screenshots/ch03-40-edit-stage-stock-note.png)

- If no window opens when you press **Print**, your browser has blocked it. Allow pop-ups for the clinic
  portal.

---

## 8. Treatment done: mark the item completed

> **Who does it:** the doctor.
>
> **When:** after you have done the treatment, for each item of the plan.
>
> **The rule:** you say when a plan item is done. Record the treatment with a **Review** stage tied to the
> item; the case then asks whether the item is completed, and your answer changes the item's status in the
> plan.

### Steps

1. In the case press **Add stage**, then **Review**.
2. In **Related Plan Item** choose the item you treated, for example **Filling**. The list also offers "None
   (not tied to a treatment)" and the other items.
3. Write the visit note: **Complaint / reason for visit** and **Findings / observations**. Press **Save
   review**. The screen says "Review saved".

   ![A review tied to a plan item](screenshots/ch03-31-review-stage-plan-item.png)

4. The case now has a heading with the item's name, **Filling**, the review under it and the question **Is
   "Filling" completed?** with **Yes** and **No**. The other stages stand together above it, under **Notes
   not tied to a treatment**.

   ![The question under the plan item](screenshots/ch03-32-item-completed-question.png)

5. Press **Yes** when the treatment is done: "Marked as completed". The item is **completed** in the plan.
6. **No** sends nothing and shows no message. The item keeps the status it has (a **Scheduled** item stays
   **Scheduled**), and the question greys out, showing **No** and **Undo**. The No is not kept: when you
   reload the page, the question is asked again.

   ![The question under the plan item after No, greyed, with Undo](screenshots/ch03-43-item-no-undo.png)

7. After **Yes** or **No** the control shows **Undo**. After **Yes**, **Undo** says "Reopened" and puts the
   item back to the status it had before the **Yes** (a **Scheduled** item is **Scheduled** again). If you
   have reloaded the page since the **Yes**, nothing is remembered and **Undo** reopens the item as
   **pending**. After **No**, **Undo** just brings the question back.
8. When you no longer need the case, press **Close case** (top right). It closes at once. A closed case can be
   read but not changed (there is no **Add stage**, **Edit** or **Delete**), and **Reopen case** brings it
   back.

When the patient leaves, reception completes the visit and collects anything still owed, such as the X-ray
charge. The visit then moves to **Done** on your list (section 1).

### Check that it worked

- After **Yes**, the screen says "Marked as completed", and the plan (**View Treatment Plan**) shows the item
  as **completed** while the other items stay as they were.
- The review stands under the item's name in the case.

### Mistakes to avoid

- Tie the review to the plan item. Without a **Related Plan Item** the question does not appear.
- Do not press **Yes** before the treatment is done. If you press it by mistake, press **Undo**: the item goes
  back to what it was before the **Yes** (to **pending** if you have reloaded the page since).
- Do not close a case that still has treatment to come: a closed case takes no new stage until you press
  **Reopen case**.

---

## 9. Medical Records: cases, estimates and plans, prescriptions

> **Who does it:** the doctor.
>
> **When:** to find a case, a plan or a prescription for any patient.
>
> **The rule:** **Medical Records** (in the menu) lists what has been recorded, patient by patient, in three
> tabs. A patient's own record has the same three parts for that patient.

### Steps

1. Choose **Medical Records**. The page says "Manage patient cases, treatment plans, and prescriptions." Its
   tabs are **Cases**, **Estimates & Plans** and **Prescriptions**.
2. **Cases** lists the cases: **Case #**, **Patient**, **Treatment Plan** (the plan's name, or "No plan"),
   **Status**, **Created by** and **Created**. **Created by** is the person who made the case: a case that
   comes from your own estimate lists you. The filter shows the **Open** cases, and you can type a case
   number or a patient's name in the search box. Press a row to open the case.

   ![The Cases tab of Medical Records](screenshots/ch03-33-medical-records-cases.png)

3. **Estimates & Plans** has two parts. **Estimates** lists estimates waiting for reception to confirm:
   "Estimates awaiting reception confirmation will appear here." **Treatment Plans** lists the plans:
   patient, case, number of procedures, estimated total, status and when it was made. **New Estimate** here,
   and **Create Estimate / Plan** on a patient's record, make an estimate that belongs to no visit. Use
   **Create estimate** on the day's list instead (section 5).
4. **Prescriptions** has a row for each case that has a prescription: patient, case, the drugs, how many, who
   prescribed them and when. Press a row to open it (section 7).
5. On a patient's record, the **Medical Records** tab has **Estimates & Plans**, **Cases** and
   **Prescriptions** for that patient (its **Cases** list has the **Created by** column too). Its
   **Estimates & Plans** list has the columns **Date**, **Invoice #**, **Description**, **Status** and
   **Amount**. It shows your estimates and also the patient's other invoices, and each row is named for what
   it is:
   - "Estimate INV-…" is an estimate that reception has not confirmed yet. Its status reads **Not yet
     confirmed**. An estimate is on reception's list the moment you create it, so there is nothing to send
     and the list has no "Send to reception" button. If the visit is cancelled afterwards, the estimate
     stays here and is on nobody's list: tell reception.
   - "Invoice INV-…" is an invoice that has been issued, part paid or paid: the consultation fee paid at
     check-in, a visit billed directly, and your own estimate once reception has confirmed it.
   - "X-ray charge: (the name)" is the charge made when an X-ray was saved (section 4).
   - An invoice with words of its own keeps them, and your note shows under the row.

   Apart from **Not yet confirmed**, the status uses the clinic's invoice words: **Issued**, **Partially
   paid**, **Paid**, **Void** and **Written off**.

   ![The patient's Estimates & Plans list](screenshots/ch03-42-estimates-and-plans-list.png)

### Check that it worked

- Today's case for the practice patient is near the top of **Cases**, with its plan named beside it.
- The prescription is in **Prescriptions**, with your name.

### Mistakes to avoid

- Do not look in **Estimates** for an estimate that reception has already confirmed: it is now a plan, under
  **Treatment Plans**.
- Do not read the **Estimates & Plans** list of a patient's record as estimates only: it also shows the
  consultation fee and the X-ray charges.

---

## 10. Doctor Reports: your week

> **Who does it:** the doctor.
>
> **When:** at the end of the week, or whenever you want to see how it is going.
>
> **The rule:** the page is read-only. It shows your own week, from Monday to Sunday.

### Steps

1. Choose **Doctor Reports**. The page says "Your week at a glance" and the dates, for example "Mon 23 Nov to
   Sun 29 Nov". The arrows and the date box change the week; the next-week arrow is off while you are in the
   current week.

   ![Your week at a glance](screenshots/ch03-34-doctor-reports-week.png)

2. Eight cards count your week: **Patients seen**, **Appointments** (with how many are "still upcoming"),
   **Completed**, **No-shows** (with how many were cancelled), **Estimates requested** (with how many are
   ready and how many invoiced), **Clinical notes**, **Prescriptions** and **Treatment plans** (with how many
   are accepted).
3. **Clinical notes**, **Prescriptions** and **Treatment plans** count what you recorded: the stages you save,
   the prescriptions you write and the plans made from your estimates.
4. **Day by day**, below the cards, has a row for each day with the columns **Appointments**, **Completed**,
   **No-show** and **Cancelled**.

### Check that it worked

- After the visit in this chapter, **Clinical notes**, **Prescriptions** and **Treatment plans** are above
  zero, and today's row counts the visit under **Completed**.

### Mistakes to avoid

- Do not look for a button to change a figure: the page is read-only. To change a note, open the case
  (section 2).
- Remember that the week runs from Monday to Sunday. Use the arrows to see another week.

---

## 11. Notifications and My profile

> **Who does it:** the doctor.
>
> **When:** whenever you want to look; and when you need to change your password.
>
> **The rule:** **Notifications** lists the tasks and memos assigned to you. **My profile** shows your details
> and lets you change your password. Changing your password signs you out on every other device and app.

### Steps

1. In **Activity**, press **Notifications**. The page says "Tasks and memos assigned to you." When there is
   nothing, it says "You're all caught up."
2. Press your name at the top right. The menu has **My profile** and **Sign out**. Press **My profile**.

   ![My profile](screenshots/ch03-35-my-profile.png)

3. **Your details** shows your name, e-mail, phone and role. They are blurred in the picture.
4. **Change your password** has **Current password**, **New password** and **Confirm new password**, and the
   button **Change password**. The new password needs at least 12 characters (the rule is on the screen and
   in chapter 1, section 1). Press **Change password** only when you mean to change it.
5. **Where you're signed in** lists the devices signed in as you, and marks the one you are using with "This
   device". **Sign out my other devices** signs out all the others.

### Check that it worked

- **Notifications** shows your tasks and memos, or "You're all caught up."
- **My profile** shows your own name and the role **Doctor**.

### Mistakes to avoid

- Do not press **Sign out my other devices** unless you used a computer that is not yours.
- Do not write your password down where others can see it, and do not give it to anyone: nobody else needs it.

---

## 12. Screens you can look at but not change

> **Who does it:** the doctor.
>
> **When:** when you need to look something up.
>
> **The rule:** these four screens are for reading. What you cannot change is not offered, or is switched off,
> and the screen says so.

### Steps

1. **Catalog** (menu). It has one tab, **Prescription**: the medicines you can prescribe, with the category,
   the capabilities and the **Stock**. The page says "Edit items under Products or Inventory."

   ![The Catalog](screenshots/ch03-36-catalog-prescription.png)

2. **Labs** (menu). A yellow box says "Read-Only Mode": "Doctors can inspect case details, status history, and
   notes, but cannot submit updates or perform deletions." The tab **Cases** lists the lab cases: **Case #**,
   **Patient**, **Service**, **Vendor**, **Due**, **Cost** and **Status**. Press a case to read its steps, its
   notes and its status history; the buttons that change the case are switched off. There is no **New Case**
   button: reception raises lab work.

   ![Labs, read-only](screenshots/ch03-37-labs-read-only.png)

3. **Services** (menu). The price list, with the tabs **Services**, **Application type** and **Tooth
   classes**. The row menu has one entry, **Request change**. It opens a sheet titled "Request a change" with
   the service's name, which says: "Changes will be submitted for admin approval before going live." The
   button is **Submit for approval**. Nothing changes in the list until the administrator approves.

   ![Request a change on a service](screenshots/ch03-38-services-request-change.png)

4. **Ortho Consent** (menu). The page says "The clinic's consent form is not set up yet. Upload each patient's
   signed form below." The list shows **Patient ID**, **Patient Name**, **Status**, **Uploaded At** and
   **Actions**. The **Status** is **Unsigned**, **Signed** or **Signed, no scan**: the last, in amber, means the
   form was marked signed but no scan is stored, so tell reception, who can upload it. **Uploaded At** shows a
   date only for a **Signed** form whose scan is stored; every other row shows "—". A **Signed** row whose scan
   is stored also has a **Download PDF** icon next to the eye. The eye opens the patient's consent page. Its
   "Uploaded on" line, with the date, is there only for a stored scan; an unsigned form says "No Consent Form
   Uploaded", and a **Signed, no scan** row says "No scan is stored". You can look; upload is not offered to
   you.

   ![Ortho Consent](screenshots/ch03-39-ortho-consent-list.png)

### Check that it worked

- Each of the four screens opens and shows its list. None offers you a button that changes the list.

### Mistakes to avoid

- Do not look for **New Case** in Labs, or an upload button in Ortho Consent: reception does both.
- Do not expect a requested change to show at once: it waits for the administrator.

---

## 13. Before the clinic goes live

Tick each line.

- [ ] The administrator has typed your **Registration number** (chapter 1, section 19). Print a practice
      prescription and check the **Reg. No.** line.
- [ ] You have signed in once and **chosen your own password** (chapter 1, section 13).
- [ ] Clinic Info holds the clinic's phone and address, so the prescription carries them (chapter 1,
      section 17).
- [ ] You have followed one visit on a practice patient: a case with its stages, the dental chart, an X-ray,
      an estimate, the treatment plan, a prescription and a completed item (sections 2 to 8).
- [ ] A practice X-ray of each type says "Charged GH₵…" and not "Nothing was charged" (section 4; chapter 1,
      section 21).
- [ ] The medicines you prescribe are in the Catalog with their stock, and the lists you choose from
      (complaints, histories, medicines, allergies, examination types) are filled in (chapter 1, sections 20
      and 22).
- [ ] Your browser allows pop-ups for the clinic portal, so the prescription window opens (section 7).

## 14. Not in this chapter

- **Lab work.** Reception raises lab cases; you can read them (section 12).
- **Create Supplemental Estimate.** This button on the plan sheet makes a further estimate for the same plan.
  It is not covered in this chapter.
- **Invoices and payments.** Reception confirms estimates, takes payments, collects what is owed and
  completes visits (chapter 2).
- The **HR app**, the **Team app** on staff phones and the **patient app**.
- **Insurance.** It is hidden until the clinic uses it (chapter 1, section 18).
- **The orthodontic consent form.** The clinic's own form is not set up yet; each patient's signed form is
  uploaded by reception.
- **Commission.** What a doctor earns, and its payouts, are the administrator's work (chapter 1, sections 11
  and 24, and the back-office chapter).
