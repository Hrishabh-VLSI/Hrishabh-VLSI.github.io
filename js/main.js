const lastModifiedDate = new Date(document.lastModified);
const formattedDate = lastModifiedDate.toLocaleDateString('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric'
});
document.getElementById('update-date').textContent = formattedDate;

const nameStr = "Hrishabh Sahu";
const titleStr = "Electrical and Electronics Engineer";
const speed = 75; 

let nameIndex = 0;
let titleIndex = 0;

function typeName() {
  if (nameIndex < nameStr.length) {
    document.getElementById("typewriter-name").innerHTML += nameStr.charAt(nameIndex);
    nameIndex++;
    setTimeout(typeName, speed);
  } else {
    document.getElementById("cursor-name").style.display = "none";
    document.getElementById("cursor-title").style.display = "inline";
    setTimeout(typeTitle, 300);
  }
}

function typeTitle() {
  if (titleIndex < titleStr.length) {
    document.getElementById("typewriter-title").innerHTML += titleStr.charAt(titleIndex);
    titleIndex++;
    setTimeout(typeTitle, speed);
  } else {
    document.querySelector('.hero-contacts').classList.add('visible');
    document.querySelector('.read-more-btn').classList.add('visible');
  }
}

window.onload = function () {
  setTimeout(typeName, 500);
};
