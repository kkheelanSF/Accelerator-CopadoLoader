document.getElementById('injectBtn').addEventListener('click', async () => {
    const statusDiv = document.getElementById('status');
    const csvData = document.getElementById('csvInput').value.trim();

    if (!csvData) {
        statusDiv.innerHTML = '<span class="error">Please paste some data!</span>';
        return;
    }

    statusDiv.textContent = 'Authenticating...';

    // 1. Get Current Tab to find User Story ID & Instance URL
    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    
    // Regex to find the User Story ID (15 or 18 chars) in the URL
    let idMatch = tab.url.match(/lightning\/r\/[a-zA-Z0-9_]+\/([a-zA-Z0-9]{15,18})/);
    
    // Fallback for Salesforce Classic URLs (just in case)
    if (!idMatch) {
        idMatch = tab.url.match(/\.com\/([a-zA-Z0-9]{15,18})/);
    }
    
    if (!idMatch) {
        statusDiv.innerHTML = '<span class="error">Error: Could not find User Story ID in URL. Are you on a User Story record?</span>';
        return;
    }
    const storyId = idMatch[1];

    // 2. The Bulletproof Session Hunter
    chrome.cookies.getAll({ name: "sid" }, async (cookies) => {
        
        // FILTER 1: Real Salesforce session IDs ALWAYS start with the Org ID prefix '00D'
        let sfCookies = cookies.filter(c => c.value.startsWith('00D'));

        if (sfCookies.length === 0) {
            statusDiv.innerHTML = '<span class="error">Error: No valid Salesforce session cookie found. Try refreshing your Salesforce tab.</span>';
            return;
        }

        // Determine the correct API endpoint. 
        // Converts "mycompany.lightning.force.com" -> "mycompany.my.salesforce.com"
        const currentUrl = new URL(tab.url);
        let apiHostname = currentUrl.hostname;
        
        if (apiHostname.includes('.lightning.force.com')) {
            apiHostname = apiHostname.replace('.lightning.force.com', '.my.salesforce.com');
        } else if (apiHostname.includes('.sandbox.my.site.com')) { // Catch digital experiences if needed
            apiHostname = apiHostname.replace('.sandbox.my.site.com', '.sandbox.my.salesforce.com');
        }

        // FILTER 2: Find the master API cookie
        let sessionCookie = sfCookies.find(c => c.domain.includes(apiHostname)) 
                         || sfCookies.find(c => c.domain.includes('.salesforce.com')) 
                         || sfCookies[0];

        const sessionId = sessionCookie.value;
        const instanceUrl = `https://${apiHostname}`;

        statusDiv.innerHTML = `Targeting API:<br/><span style="font-size:10px; color:#0070d2;">${apiHostname}</span>...`;

        // 3. Parse CSV into SObject format
        const lines = csvData.split('\n');
        const records = lines.map((line) => {
            const parts = line.split(',');
            if (parts.length < 2) return null; // Skip bad lines
            
            return {
                "attributes": { "type": "copado__User_Story_Metadata__c" },
                "copado__User_Story__c": storyId,
                "copado__Type__c": parts[0].trim(),
                "copado__Metadata_API_Name__c": parts[1].trim(),
                "copado__Action__c": "Add",         // <-- NEW: Tells Git to Add/Update the file
                "copado__Status__c": "Potential"    // <-- NEW: Tells the UI it is ready to be committed
            };
        }).filter(item => item !== null);

        if (records.length === 0) {
            statusDiv.innerHTML = '<span class="error">No valid rows found. Check format! Format should be: Type, Name</span>';
            return;
        }

        // 4. API Call (SObject Collection API for detailed error handling)
        try {
            const apiVersion = 'v60.0';
            // Using /composite/sobjects which supports allOrNone and gives row-by-row errors
            const endPoint = `${instanceUrl}/services/data/${apiVersion}/composite/sobjects`;
            
            statusDiv.innerHTML += `<br/>Uploading ${records.length} items...`;

            const response = await fetch(endPoint, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${sessionId}`,
                    'Content-Type': 'application/json'
                },
                // allOrNone: false allows valid rows to save even if one row has a typo
                body: JSON.stringify({ allOrNone: false, records: records })
            });

            const result = await response.json();

            if (response.ok) {
                // The Collection API returns an array of results for each record
                let successCount = 0;
                let errorMsgs = new Set(); // Use a Set to avoid printing the exact same error 50 times

                result.forEach(row => {
                    if (row.success) {
                        successCount++;
                    } else {
                        // Grab the exact error message from Salesforce
                        errorMsgs.add(row.errors[0].message);
                    }
                });

                if (successCount === records.length) {
                    statusDiv.innerHTML = `<span class="success"><br/>✅ Success! Added ${successCount} items. Refreshing page...</span>`;
                    setTimeout(() => { chrome.tabs.reload(tab.id); }, 1500);
                } else {
                    // Partial failure: show exactly what failed on the screen
                    const errorDetails = Array.from(errorMsgs).join('<br/>');
                    statusDiv.innerHTML = `<span class="error"><br/>⚠️ Inserted ${successCount}, but ${records.length - successCount} failed.<br/><strong>Salesforce Error:</strong><br/>${errorDetails}</span>`;
                }
            } else {
                // If the entire endpoint fails (e.g., bad session, bad URL structure)
                console.error("Salesforce API Error:", result);
                statusDiv.innerHTML = `<span class="error"><br/>Fatal API Error: ${result[0]?.message || "Check extension console."}</span>`;
            }
        } catch (err) {
            statusDiv.innerHTML = `<span class="error"><br/>Network Error: ${err.message}</span>`;
        }
    });
});