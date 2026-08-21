// netlify/functions/hubspot-lead.js
//
// Receives the maicoast.com lead form submission and creates/updates the
// contact in HubSpot automatically, plus attaches a note with all the
// topic-specific details (Medicare status, IUL goals, etc.) that don't map
// to a default HubSpot contact field.
//
// Requires one environment variable, set in Netlify (Site settings ->
// Environment variables), never committed to the repo or exposed in the
// browser:
//   HUBSPOT_TOKEN = pat-xxxxxxxx...   (the Private App access token)

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  const token = process.env.HUBSPOT_TOKEN;
  if (!token) {
    console.error('HUBSPOT_TOKEN environment variable is not set in Netlify.');
    // Return 200 so this never breaks the visitor-facing form; the miss is
    // only visible in the Netlify function logs.
    return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'not_configured' }) };
  }

  let data;
  try {
    const params = new URLSearchParams(event.body || '');
    data = Object.fromEntries(params.entries());
  } catch (err) {
    return { statusCode: 400, body: 'Invalid form data' };
  }

  if (!data.email) {
    // Nothing to upsert a contact on without an email.
    return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'no_email' }) };
  }

  const fullName = (data.name || '').trim();
  const spaceIdx = fullName.indexOf(' ');
  const firstname = spaceIdx === -1 ? fullName : fullName.slice(0, spaceIdx);
  const lastname = spaceIdx === -1 ? '' : fullName.slice(spaceIdx + 1);

  const contactProperties = {
    email: data.email,
    firstname: firstname,
    lastname: lastname,
    phone: data.phone || '',
    state: data.state || ''
  };

  try {
    const upsertRes = await fetch('https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        inputs: [
          {
            idProperty: 'email',
            id: contactProperties.email,
            properties: contactProperties
          }
        ]
      })
    });

    const upsertJson = await upsertRes.json().catch(function () { return {}; });

    if (!upsertRes.ok) {
      console.error('HubSpot contact upsert failed:', upsertRes.status, JSON.stringify(upsertJson));
      return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'hubspot_error' }) };
    }

    const contactId =
      upsertJson.results && upsertJson.results[0] && upsertJson.results[0].id;

    if (contactId) {
      const detailLines = [
        'New website lead from maicoast.com',
        data.topic ? 'Topic: ' + data.topic : '',
        data.medicare_status ? 'Medicare status: ' + data.medicare_status : '',
        data.fe_age_range ? 'Final Expense age range: ' + data.fe_age_range : '',
        data.fe_coverage_amount ? 'Final Expense coverage amount: ' + data.fe_coverage_amount : '',
        data.fe_health_rating ? 'Final Expense health rating: ' + data.fe_health_rating : '',
        data.iul_goal ? 'IUL goal: ' + data.iul_goal : '',
        data.iul_contribution ? 'IUL contribution: ' + data.iul_contribution : '',
        data.annuity_timing ? 'Annuity timing: ' + data.annuity_timing : '',
        data.annuity_goal ? 'Annuity goal: ' + data.annuity_goal : '',
        data.contact_method ? 'Preferred contact method: ' + data.contact_method : '',
        data.decision_timeline ? 'Decision timeline: ' + data.decision_timeline : '',
        data.message ? 'Message: ' + data.message : ''
      ]
        .filter(Boolean)
        .join('\n');

      const noteRes = await fetch('https://api.hubapi.com/crm/v3/objects/notes', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          properties: {
            hs_note_body: detailLines,
            hs_timestamp: Date.now()
          },
          associations: [
            {
              to: { id: contactId },
              types: [
                {
                  associationCategory: 'HUBSPOT_DEFINED',
                  associationTypeId: 202
                }
              ]
            }
          ]
        })
      });

      if (!noteRes.ok) {
        const noteJson = await noteRes.json().catch(function () { return {}; });
        console.error('HubSpot note creation failed:', noteRes.status, JSON.stringify(noteJson));
        // Contact was still created/updated successfully, so don't fail the request.
      }
    }

    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (err) {
    console.error('Error sending lead to HubSpot:', err);
    return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'unexpected_error' }) };
  }
};
