# Chapter 1 — Admin: setting up the system

This chapter is for the person who sets up the clinic's system for the first time: the
**administrator**. Follow it from the top. At the end the clinic can send text messages, keep files,
price its work, and give every doctor and staff member their own login.

*The pictures were taken on a practice copy of the system. The people in them (Sarah, Dan, Mathias),
their prices and their phone numbers are samples; real contact details are blurred. The address bar
is not shown. Use the addresses your technical contact gives you.*

## How this chapter is laid out

Sections 1 to 14 each have the same four parts, so you can find your place quickly:

1. **A grey box** that says who does the job, when, and the rule to follow.
2. **Steps**, numbered, with pictures.
3. **Check that it worked** — what you should see when it is right.
4. **Mistakes to avoid.**

## What you need before you start

- The administrator e-mail and first password the system came with.
- The clinic's **Hubtel** details (Client ID, Client Secret), the company that sends your text messages.
- The **Cloudflare R2** details (where the clinic's files are kept). Your technical contact has these.
- The clinic's real name, phone numbers, e-mail address, website, address and logo files.
- The clinic's price list, and the names, phone numbers and e-mail addresses of the doctors and staff.
- The clinic's **accountant**, for the tax rates (section 7).

> **Secrets.** The Hubtel keys, the storage keys and every password are typed in by the person who
> owns them. Never send them in a message, and never type someone else's password for them.

## Contents

1. Sign in, and look after your own account
2. Text messages (Hubtel)
3. File storage (Cloudflare R2)
4. The clinic's details and opening hours
5. Logo and pictures
6. Payment methods
7. Taxes
8. Services and prices
9. Specialties
10. Appointment types and automatic reminders
11. Doctors: add a specialist, a login and a commission rate
12. Front desk and HR staff: Add Staff
13. Each new person's first sign-in
14. Who can do what
15. Before the clinic goes live
16. Not in this chapter

---

## 1. Sign in, and look after your own account

> **Who does it:** the administrator.
>
> **When:** on the first day, and whenever you use a new computer.
>
> **The rule:** the administrator uses two apps, and each has its own sign-in page and its own
> session. The **clinic portal** is for the front desk, doctors and the administrator. The **HR app**
> is for staff records, payroll, training and access. Signing in to one does not sign you in to the
> other.

### Steps

1. Open the clinic portal in your browser. Type your e-mail and password, then press **Sign in**.

   ![The clinic portal's sign-in page](screenshots/ch01-01-portal-sign-in.png)

2. Open the HR app the same way. It has its own page with the Denel logo and "Human Resources".

   ![The HR app's sign-in page](screenshots/ch01-01-hr-sign-in.png)

3. Open **My profile**: click your name at the top right, then **My profile**. It shows your name,
   e-mail, phone and role, and lets you change your password. It is in both apps.

   ![My profile](screenshots/ch01-02-my-profile.png)

4. To change your password, type the current one, then the new one twice, and press **Change
   password**. A new password must have **at least 12 characters**, must not contain your e-mail
   address, the clinic's name ("denel", "dental", "clinic") or a common word ("password", "admin",
   "welcome", "qwerty", "letmein", "changeme"). A short sentence you can remember works well.
   Changing your password signs you out on every other device and app.

5. If you have used a computer that is not yours, press **Sign out my other devices**, further down
   My profile. The box lists the devices that will be signed out; you stay signed in here.

   ![Signing out the other devices](screenshots/ch01-03-sign-out-other-devices.png)

### The first administrator account

The yellow note on My profile applies to the administrator account the system came with:
**this is the recovery administrator account.** Its password is set again every time the system is
updated, so a password you choose for it will not last. Keep it for emergencies. For daily work,
create **your own administrator login** (section 12, role *Administrator*) and use that.

### If someone forgets their password

An administrator can set a new one: HR app → **Staff** → the person → **Access** → **Edit** →
**Reset password** (section 14). They are asked to choose their own at their next sign-in.

### Check that it worked

- After **Sign in** you land on the dashboard.
- Your name and role show at the top right.
- After changing your password, the other devices ask for a sign-in.

### Mistakes to avoid

- Do not use the recovery account for daily work, and do not share its password.
- Do not write a password on a note stuck to the computer.
- Do not use one login for several people. Every person has their own.

---

## 2. Text messages (Hubtel)

> **Who does it:** the administrator, with the clinic's Hubtel details to hand.
>
> **When:** once, before the clinic opens; again only if the clinic changes its Hubtel account or the
> name patients see on its texts.
>
> **The rule:** every text the system sends — reminders, payment texts, codes — goes out through this
> one Hubtel account. The **Sender ID** is the name patients see the message come from. It can have
> **at most 11 characters**. The name is set here and nowhere else.

### Steps

1. Open **Settings** (the gear at the bottom of the left menu), then **Integrations & APIs**. The
   page shows one tile for each connection the clinic uses.

   ![The Integrations page](screenshots/ch01-04-integrations-hub.png)

2. On **Hubtel SMS** press **Configure**.
3. Type the **Sender ID** (for example *Denel*), the **Client ID** and the **Client Secret**. Press
   **Save**. Once saved, the two keys show only their last four characters.

   ![The Hubtel page](screenshots/ch01-05-hubtel.png)

4. Under **Send a test SMS to**, type **your own phone number** and press **Send test SMS**. It sends
   one real message and uses one text credit.

### Check that it worked

- The page says the test text was sent, and your phone receives it within a few seconds, from the
  Sender ID you chose: "Denel: this is a test message. Your Hubtel SMS settings work."
- On the Integrations page the **Hubtel SMS** tile says **Connected**.

### Mistakes to avoid

- Do not test with a number that is not yours or that did not agree to receive a text.
- A Sender ID longer than 11 characters is refused. Keep it short.
- Do not type the keys on a shared screen.

**Resend (e-mail)** needs nothing here. Its tile says "Set on the server. Nothing to do on this page."

---

## 3. File storage (Cloudflare R2)

> **Who does it:** the administrator, together with the technical contact who holds the details.
>
> **When:** once, before the clinic opens.
>
> **The rule:** the clinic keeps its photos, documents, X-rays and backups in two storage areas
> ("buckets"). The **public** one holds only the logo and pictures of the clinic's own brand. The
> **private** one holds everything else and must have **no public access**.

### Steps

1. Settings → **Integrations & APIs** → **Cloudflare R2** → **Configure**.
2. Fill in **Endpoint URL**, **Public bucket**, **Private bucket**, **Region**, **Public bucket URL**,
   **Access key ID** and **Secret access key**. The **Plan quota** is optional. Press **Save**.

   ![The Cloudflare R2 page](screenshots/ch01-06-r2-storage.png)

3. Press **Test connection**.
4. Go back to Integrations and open **Storage Routing**. Patient records, staff files, system
   documents and everything else already use Cloudflare R2. There is nothing to change.

### Check that it worked

- **Test connection** answers with a tick for the public bucket and a tick for the private bucket.
- The **Storage usage** box at the bottom shows how much is stored.
- The **Cloudflare R2** and **Storage Routing** tiles say **Connected**.

### Mistakes to avoid

- Never make the private bucket public.
- Do not change Storage Routing unless your technical contact asks you to.

---

## 4. The clinic's details and opening hours

> **Who does it:** the administrator.
>
> **When:** once, before the clinic opens; again when the clinic's name, phone, address or hours
> change.
>
> **The rule:** the **Short name** is the clinic's name inside patient texts, so write it the way
> patients know the clinic. **Opening hours are for information only.** Nothing in the system uses
> them: they do not limit bookings and they do not decide when reminders are sent.

### Steps

1. Settings → **Clinic Profile** → **Clinic Info**.
2. Check **Clinic name (long)** and **Short name**. Both are filled in for you.
3. Under **Outbound channels**, leave **Email From — display** and **Email From — address** as they
   are unless your technical contact says otherwise. The name patients see on texts is set on the
   Hubtel page (section 2), not here.
4. Under **Contact**, press **Add phone** and type each of the clinic's phone numbers in the
   international form (for example +233…). Fill in **Public email**, **Website** and the address.
5. Leave a **Social** box empty unless you are sure of the exact handle.
6. Press **Save clinic info**. The page says it was saved.

   ![Clinic Info](screenshots/ch01-07-clinic-info.png)

7. Scroll down to **Operating Hours**. Switch a day **Open** or **Closed** and set its opening and
   closing times. Monday to Saturday 08:00 to 17:00 and Sunday closed are the starting values. Press
   **Save Hours**.

   ![Operating hours](screenshots/ch01-08-operating-hours.png)

The third tab, **Module Visibility**, lets you hide menu items the clinic does not use. A hidden page
can still be opened by its address.

### Check that it worked

- After a reload, every value you saved is still there.

### Mistakes to avoid

- Do not type a made-up phone number or social handle; it may belong to someone else.
- Do not rely on the opening hours to stop bookings outside them.

---

## 5. Logo and pictures

> **Who does it:** the administrator.
>
> **When:** once, before the clinic opens.
>
> **The rule:** the clinic's logo appears in the portal, the patient app and on sign-in pages. There
> are **two wide-logo slots**: one for light backgrounds (the menu) and one for dark backgrounds (the
> sign-in page and the kiosk). The dark one is optional; leave it empty to use the built-in
> gold logo.

### Steps

1. Settings → **Clinic Profile** → **Brand Assets**.
2. Press **Upload icon** and choose the square logo. Press **Upload light logo** and choose the wide
   logo. Files can be SVG, PNG or WebP. Optionally add the dark logo, a fallback logo and a favicon.
3. Under **Login / background images**, add the pictures for the portal's sign-in screen, or leave
   the built-in photos.
4. Press **Save brand assets**. The changes show after the next page load.

   ![Brand assets](screenshots/ch01-09-brand-assets.png)

### Check that it worked

- After a reload, the new icon shows at the top left, and the **Sidebar preview** shows both versions.

### Mistakes to avoid

- Use only files the clinic owns.
- The favicon shows in the Team app and the patient app only after their next update.

---

## 6. Payment methods

> **Who does it:** the administrator.
>
> **When:** once, before the clinic opens; again if the clinic starts taking a new kind of payment.
>
> **The rule:** every payment is taken with one of these methods. A new system comes with **Cash,
> Mobile Money, Card / POS and Bank Transfer**, plus **Insurance** and **Wallet credit** (money a
> patient has paid in advance). Each method says where it is recorded in the clinic's accounts
> (**Posts To**).

### Steps

1. Settings → **Finance & Billing** → **Payment Methods**. Read the list.

   ![Payment methods](screenshots/ch01-10-payment-methods.png)

2. To add a method, press **Add Method**. Type a **Display name** and choose **Posts To**: the account
   the money goes to (Cash on Hand, Bank, Mobile Money, Card / POS, Insurance, or Patient Deposits).
   Save it. The page says the payment method was created.

### Check that it worked

- The method shows in the list as **Active**.

### Mistakes to avoid

- Leave **Insurance** and **Wallet credit** as they are.
- Choose the account the money really lands in. If you are not sure, ask the accountant.

---

## 7. Taxes

> **Who does it:** the administrator and the clinic's **accountant**.
>
> **When:** before the clinic opens, and whenever the law changes a rate.
>
> **The rule:** the accountant must **confirm every rate on this page before the clinic goes live**;
> the page says so in orange. VAT, NHIL and GETFund are added to the price of a service only when
> that service has **Tax exempt** switched off (section 8).

### Steps

1. Settings → **Finance & Billing** → **Taxes & Levies** → **General Taxes**. The page lists the
   active rates and the day each one began.

   ![General taxes](screenshots/ch01-11-taxes.png)

2. Send the list to the accountant. If a rate is wrong, press **Set rate**, choose the tax, type the
   new rate, say what it applies to, add a note, and save. The old rate is kept as history.
3. The second tab, **Payroll Taxes & Brackets**, is for payroll. It is set up in the HR chapter.

### Check that it worked

- The accountant has confirmed the rates, in writing.

### Mistakes to avoid

- Do not guess a rate.
- Do not open the clinic before the accountant has confirmed these rates.

---

## 8. Services and prices

> **Who does it:** the administrator.
>
> **When:** before the clinic opens; again whenever a price or a service changes.
>
> **The rule:** every treatment the clinic charges for is a **service** with a price in cedis. The
> **application type** says what the price is for: a whole visit, the whole mouth, one tooth, and so
> on. Prices are typed in cedis (for example 200 or 200.50).

### Steps

1. Open the menu button (top left) and choose **Services**. It has three tabs: **Services**,
   **Application type** and **Tooth classes**. The last two are already filled in.

   ![The services list](screenshots/ch01-12-services.png)

2. Press **New service**. Step 1, **Service details**:
   - tick the **Category** (**Clinic**, **X-ray** or **Lab**);
   - type the **Service name** and the **Amount (GHS)**;
   - choose the **Application type** (table below);
   - leave **Tax exempt** on unless the accountant says this service is taxed;
   - leave **Active** and **Discount eligible** on unless you have a reason.

   ![Creating a service](screenshots/ch01-13-new-service.png)

   Press **Create & next**. The service now exists.

3. Step 2, **Price matrix**. A service billed per tooth can have **variants**: versions with their own
   price, such as Filling in Amalgam and in Composite, optionally priced by tooth class (Molar,
   Premolar, Canine, Incisor). Press **Add variant** for each one and fill in its price, then press
   **Save pricing** (the button reads **Saved** when there is nothing left to save). A service with a
   flat price, such as a consultation, has nothing to set here. Press **Next**.

   ![Variants and prices](screenshots/ch01-26-service-price-matrix.png)

4. Step 3, **Assign doctors**, is optional: the doctor of a visit is credited with every service of
   the visit automatically, at the doctor's usual rate, except the consultation, X-ray and lab
   services, which earn nothing whatever is linked. Open it only to give a doctor a different rate
   for a service that pays commission (section 11). Press **Done**.
5. To change a service later, open its row's menu (the three dots) and choose **Edit**. Pressing
   **Save & next** on step 1 saves your change.

| Application type | What the price is for |
|---|---|
| None (flat price) | One price, nothing to count |
| Per session | One price per visit, such as a consultation |
| Whole mouth | One price for the whole mouth, such as scaling and polishing |
| Per tooth | A price for each tooth treated; can have variants and tooth-class prices, such as a filling |
| Arch, Quadrant, Per surface, Per unit, Bridge | Also offered; choose the one that matches how the clinic charges |

### Check that it worked

- The service shows in the list with a code such as SVC-000003, the category and the amount, and says
  **Approved**.
- Reopen a service with variants: its variants and prices are still there.

### Mistakes to avoid

- **Create & next** creates the service at once. Fix a mistake with **Edit**; do not make a second one.
- Do not switch **Tax exempt** off without the accountant's word.
- Enter the clinic's own price list, not the sample prices shown in the pictures.

---

## 9. Specialties

> **Who does it:** the administrator.
>
> **When:** before adding doctors (section 11).
>
> **The rule:** a doctor is given one specialty from this list. The list is already filled in.

### Steps

1. Settings → **Clinical & Charting** → **Specialties**. Eight specialties are listed: Endodontics,
   General Dentistry, Implantology, Oral Surgery, Orthodontics, Paediatric Dentistry, Periodontics and
   Prosthodontics.

   ![Specialties](screenshots/ch01-14-specialties.png)

2. Use **Add Specialisation** only if the clinic needs one that is missing.

The other tabs beside it (examinations, complaints, allergies and so on) are the lists the doctors use
at the chair. They are filled in. Leave them.

### Check that it worked

- The specialty you need shows in the list as **Active**.

### Mistakes to avoid

- Do not add a specialty that is already in the list under a slightly different spelling (for
  example "Pediatric Dentistry" next to "Paediatric Dentistry"). Doctors would end up split across
  two entries.

---

## 10. Appointment types and automatic reminders

> **Who does it:** the administrator.
>
> **When:** before the clinic opens.
>
> **The rule:** an **appointment type** (Check-up, Treatment…) has a colour on the calendar. A
> **reminder** is a text sent to the patient a set number of hours before the appointment. **All
> reminders are set up in one place: Scheduling → Reminders.** The scheduler (step 7) must be on for
> any reminder to go out.

### Steps

1. Settings → **Scheduling** → **Appointment Types**. A new system comes with five: Check-up,
   Consultation, Emergency, Follow-up and Treatment, each with a colour. Press **Add Type** for
   another: a display name and a colour.

   ![Appointment types](screenshots/ch01-15-appointment-types.png)

2. Open the **Reminders** tab. **Default Policies (All Types)** apply to every appointment type that
   has none of its own. A new system comes with a reminder **24 hours before** the appointment. (The
   picture also shows a 2-hour reminder that was added during practice.)

   ![Reminders](screenshots/ch01-16-reminders.png)

3. To add one, press **Add Stage**. Choose **Before Appointment**, the **Hours Before** (a whole number
   from 1 to 720) and the **SMS Template**. The box lists the texts that cannot be used for a reminder
   and why. Press **Save Stage**.

   ![Adding a reminder](screenshots/ch01-17-add-reminder-stage.png)

4. **CRM & Messaging → SMS Templates** holds every text the system sends. Press the pencil on a card
   to change its words. Each card lists the **details it can fill in** (for example {firstName},
   {date}); write them **exactly as listed, in curly brackets**.

   ![SMS templates](screenshots/ch01-18-sms-templates.png)

5. **CRM & Messaging → Automations** sets the birthday greeting (switch, send time and wording), the
   months for recall and recare plans, the cooldown between payment reminders, and the **quiet hours**
   during which queued texts wait. Press **Save CRM policies**. Appointment reminders are not set here;
   the page points to Scheduling → Reminders.

   ![Automations](screenshots/ch01-19-crm-automations.png)

6. **Scheduling → Sound & Alerts** sets the alert that rings in the portal before an appointment (30
   minutes by default) until someone acknowledges it. **Each front-desk computer must allow sound for
   the portal once per browser**; the page explains how in Chrome, Edge, Firefox and Safari.

7. Settings → **Integrations & APIs** → **Scheduled jobs**. The **Built-in scheduler** switch must be
   **on**, so the clinic's timed tasks run by themselves. Leave **External scheduler** off. The page
   lists each task and when it last and will next run.

   ![Scheduled jobs](screenshots/ch01-20-scheduled-jobs.png)

### Check that it worked

- The Scheduled jobs page shows **scheduler-tick** running about every 15 minutes with the status
  **success**.
- The reminder you added shows in the Reminders list.

### Mistakes to avoid

- Press **Run** on a task only when you mean to. Tasks that send texts or e-mails send them to
  **real people**.
- Do not change the two scheduler switches unless your technical contact asks you to.
- Do not put a text in a reminder that uses details it cannot fill; the system refuses it.

---

## 11. Doctors: add a specialist, a login and a commission rate

> **Who does it:** the administrator.
>
> **When:** for each doctor, before they start work.
>
> **The rule:** a doctor is added as a **specialist**, in the clinic portal, not in the HR app. Doctors
> are paid a **percentage of each service they perform**: the clinic's usual rate is set on the doctor,
> and a service can set a different one. Giving a doctor a **portal login** gives them the **Doctor**
> role. The doctor sees patients, appointments, medical records, X-rays and estimates; they cannot
> take payments and have no access to staff or payroll.

### Steps

1. In the menu choose **Specialists**. The list shows each doctor's type, contact, commission and
   status.

   ![The specialists list](screenshots/ch01-21-specialists.png)

2. Press **Add specialist**. Choose the **Type**: **Internal** (works for the clinic) or **External** (a
   visiting provider). Type the **Full name**, choose the **Specialisation**, and type the **Email**
   and **Phone**.
3. Type the **Commission %**. It is required: the clinic's usual rate, from 0 to 100. With 0, the
   doctor earns only on services that set their own rate. **Withholding %** is tax the clinic holds
   back from the commission; leave it blank if unsure and ask the accountant. **TIN** is optional.

   ![Add specialist](screenshots/ch01-22-add-specialist.png)

4. To let the doctor sign in, switch on **Create a portal login**. The box explains what the Doctor
   role includes. Type a **Temporary password** twice. They sign in with their e-mail and will be asked
   to choose their own password the first time.

   ![Create a portal login](screenshots/ch01-23-add-specialist-login.png)

5. Press **Create specialist**. Give the doctor the temporary password **privately**.
6. Open the doctor from the list. The **Commission** tab shows the default rate and what has been
   earned, and **Edit** changes the rate. The **Access** tab shows what the doctor can do.

   ![Commission tab](screenshots/ch01-24-specialist-commission.png)

   ![Access tab](screenshots/ch01-25-specialist-access.png)

7. A doctor earns their usual rate on every service of a visit they are the doctor of, so nothing
   has to be linked (the consultation, X-ray and lab services earn nothing, whatever is linked). Link
   the doctor to a service only when they should earn something different on it:
   in **Services**, open a service's menu → **Edit** → **Save & next** → **Next**, to step 3
   **Assign doctors**. Press **Add doctor** and choose the doctor. Leave **Commission %** empty to
   use the doctor's usual rate, type a different rate for this service, or switch on
   **No commission** to waive it. Press **Save doctor links**; the button then reads **Saved**.
   Press **Done**.

   ![Assigning doctors](screenshots/ch01-27-service-doctors-commission.png)

### Check that it worked

- The doctor shows in the Specialists list as **Active**, with the rate.
- The doctor's Access tab lists the Doctor bundles and no payments.
- If you linked the doctor to a service, step 3 of the service says "Blank: (the doctor's name)
  earns their default rate, (the rate)%."

### Mistakes to avoid

- Do not add a doctor in the HR app; Add Staff does not offer the Doctor role.
- Do not leave **Commission %** at a rate the clinic has not agreed.
- Do not send the temporary password by text message.

---

## 12. Front desk and HR staff: Add Staff

> **Who does it:** an **administrator** (any role); an **HR administrator** can add Staff,
> Receptionist and Lab Technician only.
>
> **When:** for each new person, before their first day.
>
> **The rule:** everyone who works at the clinic, except doctors, is added in the **HR app** under
> **Staff → Add Staff**, with **one system role** that decides what they can do and where they can sign
> in. A first password is handed over privately and the person **chooses their own** at first
> sign-in.

### Steps

1. In the HR app, open **Staff**. The page lists everyone, with **Add Staff** at the top right.

   ![The staff list](screenshots/ch01-28-hr-staff-list.png)

2. Press **Add Staff**. A sheet with **five steps** opens. A step unlocks after the one before it;
   press **Next** to move on and the step names to go back.
   - **Identity:** **Full name** and **Email** are required. Phone, date of birth and the other boxes
     are optional. A phone number that belongs to another staff member is refused.

   ![Add Staff, Identity](screenshots/ch01-29-add-staff-identity.png)

   - **Contact:** address, emergency contact, next of kin. All optional.
   - **Employment:** position, department, **Employment type** (required), SSNIT number, dates.
   - **Pay:** the bank account the salary is paid into.
   - **Access:** an **Initial password** (required), the switch **Require password change on first
     login** (leave it **on**), the **System role** (required) and the capabilities **On payslip**,
     **Tracks attendance** and **Requires license**.

   ![Add Staff, Access](screenshots/ch01-30-add-staff-access.png)

3. Choose the **System role**. An administrator is offered the roles below.

   ![The roles offered](screenshots/ch01-31-add-staff-roles.png)

| Role | Signs in to | For |
|---|---|---|
| Staff | Team app | non-clinical staff: own attendance, payslips, requests, training |
| Receptionist | Portal and Team app | the front desk: patients, appointments, payments |
| Lab Technician | Team app | lab cases, from a phone |
| HR Administrator | HR app | staff records, payroll, tax, performance, training |
| External Trainer | HR app | training authoring only |
| Administrator | Portal and HR app | everything |

4. Press **Create member**. The new person appears in the list with a staff number such as FDM-S0001.
5. Give the person their first password **privately**.

If the page is closed or reloaded by mistake, what you typed is kept in this browser and offered back
the next time you press **Add Staff** (the password never is). **Cancel** asks first, and **Discard**
removes what you typed.

### Check that it worked

- The new row shows the person's staff number, position, system role and **Active**.
- Open the person → **Access**: the role and the permissions are what you expect.

### Mistakes to avoid

- Do not add a doctor here (section 11).
- Do not try to give two people the same phone number; the Team app signs people in by phone number.
- Do not choose **Administrator** for anyone who does not need everything.
- Leave **Require password change on first login** on.

---

## 13. Each new person's first sign-in

> **Who does it:** the new person; the administrator watches that it works.
>
> **When:** on the person's first day.
>
> **The rule:** the person signs in with their e-mail and the first password, then **must choose their
> own**. After that nobody else, including the administrator, knows it.

### Steps

1. The person opens the app for their role: the **portal** (front desk, doctors, administrator) or the
   **HR app** (HR administrator, administrator).
2. They type their e-mail and the first password and press **Sign in**.
3. The page **Choose a new password** opens. They type the password they were given, then a new one
   twice, and press **Update password**. The password rule is the one in section 1.

   ![Choosing a new password](screenshots/ch01-44-choose-your-password.png)

4. They land on their dashboard. A doctor's menu holds the clinical pages and no payments, finance or
   settings. A receptionist's has the front-desk pages and payments but no settings or access
   management. An HR administrator's HR app has no **Access Management**.

### Check that it worked

- The person reaches the dashboard and does not see the password page again.
- A person who tries the wrong app is told so in plain words: the portal says the account does not
  have access to the clinic portal, and the HR app shows a "No HR access" page.

### Mistakes to avoid

- Do not choose the password for the person.
- Do not test a new login in your own browser window: use a private window, so you stay signed in
  as yourself.

---

## 14. Who can do what

> **Who does it:** the **administrator**. Access Management is for administrators only.
>
> **When:** at setup, and whenever someone changes job.
>
> **The rule:** a person's access is their **role** (their job) plus any **bundles** (ready-made sets of
> permissions). Use roles and bundles. Leave the matrices alone unless your technical contact asks you
> to use them. **The front desk may delete only** appointments, compliance records, insurance records,
> inventory, items, ortho consent, products, messages and texts. They cannot delete patients, medical
> records, X-rays, payments or services.

### Steps

1. In the HR app open **Access Management**. It has five tabs.

   ![Access Management](screenshots/ch01-36-access-overview.png)

2. **Overview → Who can do this?** Choose a module and an action, then **Check**. It lists the roles
   and the people who can do it. Administrators are not checked: they can do everything.

   ![Who can do this?](screenshots/ch01-37-who-can-do-this.png)

3. **Roles** lists the built-in roles, the apps each signs in to, and how many bundles each has. Built-in
   roles keep their names and cannot be deleted.

   ![Roles](screenshots/ch01-38-access-roles.png)

4. **Bundles** lists the ready-made sets of permissions.

   ![Bundles](screenshots/ch01-39-access-bundles.png)

5. **Portal Matrix** and **Team app Matrix** show, role by role, what is ticked. A role **follows its
   bundles** until you change a tick and press **Save changes**. Then a box explains what is replaced
   and asks you to confirm. **Return to bundles** puts it back. A built-in role goes back to its
   bundles at the next system update.

   ![The Portal Matrix](screenshots/ch01-40-portal-matrix.png)

   ![A changed tick, not saved](screenshots/ch01-41-matrix-unsaved.png)

   ![The confirmation](screenshots/ch01-42-matrix-save-confirm.png)

   ![The Team app Matrix](screenshots/ch01-43-team-app-matrix.png)

6. **One person:** HR app → **Staff** → the person → **Access**. It shows their clinic tag, role,
   bundles and every permission.

   ![A person's access](screenshots/ch01-33-staff-access-tab.png)

7. Press **Edit** to open **Edit access**. You can change the **Clinic tag** and the **System role**,
   **Reset password** for the person, switch **Portal** and **Team app** on or off for this one person
   ("Toggling saves immediately"), and add **extra bundles**. Press **Save changes**.

   ![Edit access](screenshots/ch01-34-edit-access-sheet.png)

8. The **Sessions** tab lists where the person is signed in. **Sign out everywhere** signs them out of
   every app.

   ![Sessions](screenshots/ch01-35-staff-sessions-tab.png)

### When someone leaves or must be stopped

In **Staff**, open the three dots on the person's row.

![The row menu](screenshots/ch01-32-staff-row-menu.png)

| Choose | What happens | When to use it |
|---|---|---|
| **Deactivate** | They are signed out everywhere and cannot sign in to any app until you reactivate them. Their records are kept. | Someone is away or suspended for a while |
| **Offboard staff member** (on the person's **Access** tab) | Their role and app access are removed, they are signed out everywhere and cannot sign in again, and the record is archived. You must give a reason; it is kept in the audit log. | Someone has left the clinic |
| **Delete** | For a person with a login, the same as Offboard. For a person without one, the record is archived. | Rarely; you are asked for a reason |

![Deactivate asks first](screenshots/ch01-46-deactivate-confirm.png)

![Offboard](screenshots/ch01-45-offboard-card.png)

You cannot deactivate, offboard or delete **your own** account. An **HR administrator** can do these
things only for Staff, Receptionist and Lab Technician; a Doctor, an HR administrator, an External
Trainer or an Administrator needs an **administrator**.

### Check that it worked

- A deactivated person who tries to sign in sees: "Your account has been deactivated. Please contact
  your administrator."
- The person's row shows the new status.

### Mistakes to avoid

- Do not use **Offboard** for someone who is only away; use **Deactivate**.
- Do not save the matrix "to see what happens": it changes what a whole role can do straight away.
- Do not give a bundle to one person to get around their role. Change the role if the job changed.

---

## 15. Before the clinic goes live

Tick each line.

- [ ] The accountant has confirmed the tax rates (section 7).
- [ ] The Hubtel test text arrived on your phone (section 2).
- [ ] Cloudflare R2 passes **Test connection**; your technical contact has confirmed that the storage
      accepts the clinic's live addresses (section 3).
- [ ] The **Database Backup** tile on Integrations says **Needs setup**. Ask your technical contact to
      set it up before the clinic opens; it is not covered in this chapter.
- [ ] The clinic's real name, phone, e-mail, address, logo and opening hours are saved (sections 4 and 5).
- [ ] Payment methods and the real price list are in; every doctor has their usual commission rate
      (section 11), and a service on which a doctor earns something different is linked to them
      (sections 6, 8 and 11).
- [ ] The five appointment types, the 24-hour reminder and the **Built-in scheduler** are on, and
      **scheduler-tick** shows **success** (section 10).
- [ ] Every front-desk computer allows sound for the portal (section 10).
- [ ] You have **your own named administrator login**, and the recovery account's password is stored
      safely (section 1).
- [ ] Every person has been added with their **own** role, was given a first password privately, and
      has signed in once and **chosen their own password** (sections 12 and 13).
- [ ] Nobody uses another person's login.

## 16. Not in this chapter

- The **front desk** and **doctor** chapters: booking, check-in, treatment and payments.
- The **HR chapter**: payroll, leave, attendance and training.
- The **back-office chapter**: reports, finance and commission payouts.
- The **Team app** on staff phones, the **patient app**, and **Database Backup**.
