# WhatsApp template for the daily report

The words of a WhatsApp template are approved by Meta and cannot be changed from this app.
Create this template in WhatsApp Manager (category: Utility, language: English, name: `daily_report`).
When it is approved, set `WHATSAPP_TEMPLATE_DAILY_REPORT=daily_report` on the server and restart it.
Until then the older template is sent, with its older words.

```
*{{1}}*
Daily report · {{2}}

Money received: *{{3}}*
Cash: {{4}}
UPI: {{5}}
Card: {{6}}
Other: {{7}}
Money paid out: *{{8}}*

Billed, paid or not: *{{9}}*
Consultation: {{10}}
Lab & radiology: {{11}}
Procedures: {{12}}
Services: {{13}}
Pharmacy: {{14}}
Ward: {{15}}
Expenses: *{{16}}*
To collect from patients: *{{17}}*

New patients: {{18}}
OP visits: {{19}}
Appointments: {{20}}
Admissions: {{21}}
Discharges: {{22}}
In hospital: {{23}}

Sent by your hospital software.
```
